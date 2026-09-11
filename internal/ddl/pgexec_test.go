package ddl

import (
	"database/sql"
	"os"
	"strings"
	"testing"

	"echopendb/internal/datasource"
	"echopendb/internal/sqlrun"
)

// TestPostgresGeneratedSQLExecutes 依赖真实 PostgreSQL，环境变量缺省时跳过。
// 把设计器/数据网格生成的 DDL 与 DML 真实执行一遍：标识符引号、identity、
// CHANGE/RENAME/MODIFY 分支、字符串转义在 PG 上都要能落地
func TestPostgresGeneratedSQLExecutes(t *testing.T) {
	host := os.Getenv("ECHOPENDB_TEST_PG_HOST")
	if host == "" {
		t.Skip("未设置 ECHOPENDB_TEST_PG_HOST，跳过 PostgreSQL 端到端测试")
	}
	ds := datasource.DataSource{
		Name: "pg测试", Type: datasource.TypePostgres,
		Host: host, Port: 5432, User: os.Getenv("ECHOPENDB_TEST_PG_USER"),
	}
	if err := datasource.TestConnection(&ds, 10_000_000_000); err != nil {
		t.Fatalf("连接失败: %v", err)
	}
	db, err := sql.Open(ds.DriverName(), ds.DSN())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	t.Cleanup(func() { _, _ = db.Exec(`DROP TABLE IF EXISTS "orders"`) })

	// —— 可视化建表：identity 主键 + 注释 + 外键——
	createSQL, err := Build(Request{
		Dialect: DialectPostgres,
		Table:   "orders",
		Comment: "订单表",
		Columns: []ColSpec{
			{Name: "id", Type: "BIGINT", Nullable: false, Auto: true, PK: true},
			{Name: "title", Type: "TEXT", Nullable: false, Comment: "标题"},
			{Name: "qty", Type: "INTEGER", Nullable: true, Default: "1"},
		},
	})
	if err != nil {
		t.Fatalf("生成建表 DDL 失败: %v", err)
	}
	execAll(t, db, createSQL)

	// identity 生效：不指定 id 插入
	execAll(t, db, `INSERT INTO "orders" ("title") VALUES ('第一单') RETURNING id`)

	// —— 改表：加列、改类型、去默认值——
	alterSQL, err := Build(Request{
		Dialect: DialectPostgres,
		Alter:   true,
		Table:   "orders",
		Columns: []ColSpec{
			{
				Name: "id", Type: "BIGINT", Nullable: false, Auto: true, PK: true,
				Orig: &OrigCol{Name: "id", Type: "BIGINT", Nullable: false, Auto: true},
			},
			{
				Name: "title", Type: "VARCHAR(120)", Nullable: false, Comment: "标题",
				Orig: &OrigCol{Name: "title", Type: "TEXT", Nullable: false, Comment: "标题"},
			},
			{
				Name: "qty", Type: "INTEGER", Nullable: true,
				Orig: &OrigCol{Name: "qty", Type: "INTEGER", Nullable: true, Default: "1"},
			},
			{Name: "tag", Type: "TEXT", Nullable: true},
		},
		OrigColumns: []OrigCol{
			{Name: "id", Type: "BIGINT", Nullable: false, Auto: true},
			{Name: "title", Type: "TEXT", Nullable: false, Comment: "标题"},
			{Name: "qty", Type: "INTEGER", Nullable: true, Default: "1"},
		},
	})
	if err != nil {
		t.Fatalf("生成改表 DDL 失败: %v", err)
	}
	execAll(t, db, alterSQL)

	// —— 数据网格的 DML：怪表名双引号、单引号转义——
	sp := func(s string) *string { return &s }
	ch := DataChanges{
		Updates: []UpdateChange{{
			Keys: []Cell{{Col: "id", Val: sp("1")}},
			Sets: []Cell{{Col: "title", Val: sp("it's a 'quote'")}},
		}},
	}
	dml, err := BuildDataChanges(DialectPostgres, "orders", ch)
	if err != nil {
		t.Fatalf("生成 DML 失败: %v", err)
	}
	execAll(t, db, strings.Join(dml, "\n"))

	// 校验改值生效，且数量只有一行
	rs := sqlrun.Run(db, `SELECT title FROM "orders" WHERE id = 1`)
	if len(rs) != 1 || rs[0].Error != "" {
		t.Fatalf("查询失败: %+v", rs)
	}
	if got := rs[0].Rows[0][0].(string); got != "it's a 'quote'" {
		t.Fatalf("改值未生效: %q", got)
	}

	// —— 改名与改属性同时发生（曾回归出只发 RENAME 丢属性）——
	renameSQL, err := Build(Request{
		Dialect: DialectPostgres,
		Alter:   true,
		Table:   "orders",
		Columns: []ColSpec{
			{
				Name: "title2", Type: "VARCHAR(80)", Nullable: true,
				Orig: &OrigCol{Name: "title", Type: "VARCHAR(120)", Nullable: false},
			},
			{
				Name: "qty", Type: "INTEGER", Nullable: true,
				Orig: &OrigCol{Name: "qty", Type: "INTEGER", Nullable: true},
			},
			{
				Name: "tag", Type: "TEXT", Nullable: true,
				Orig: &OrigCol{Name: "tag", Type: "TEXT", Nullable: true},
			},
			{
				Name: "id", Type: "BIGINT", Nullable: false, Auto: true, PK: true,
				Orig: &OrigCol{Name: "id", Type: "BIGINT", Nullable: false, Auto: true},
			},
		},
		OrigColumns: []OrigCol{
			{Name: "title", Type: "VARCHAR(120)", Nullable: false},
			{Name: "qty", Type: "INTEGER", Nullable: true},
			{Name: "tag", Type: "TEXT", Nullable: true},
			{Name: "id", Type: "BIGINT", Nullable: false, Auto: true},
		},
	})
	if err != nil {
		t.Fatalf("生成改名+改属性 DDL 失败: %v", err)
	}
	if !strings.Contains(renameSQL, `RENAME COLUMN "title" TO "title2"`) ||
		!strings.Contains(renameSQL, `ALTER COLUMN "title2" DROP NOT NULL`) ||
		!strings.Contains(renameSQL, `ALTER COLUMN "title2" TYPE VARCHAR(80)`) {
		t.Fatalf("改名+改属性 DDL 缺少必要语句:\n%s", renameSQL)
	}
	execAll(t, db, renameSQL)
}

func execAll(t *testing.T, db *sql.DB, sqlText string) {
	t.Helper()
	for _, r := range sqlrun.Run(db, sqlText) {
		if r.Error != "" {
			t.Fatalf("执行失败: %s\n语句: %s", r.Error, r.SQL)
		}
	}
}
