package meta

import (
	"database/sql"
	"os"
	"strconv"
	"strings"
	"testing"

	"echopendb/internal/datasource"
)

func openSQLite(t *testing.T) *sql.DB {
	t.Helper()
	ds := datasource.DataSource{Type: datasource.TypeSQLite, Path: t.TempDir() + "/meta.db"}
	db, err := sql.Open(ds.DriverName(), ds.DSN())
	if err != nil {
		t.Fatalf("打开 SQLite 失败: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	return db
}

func TestSQLiteMeta(t *testing.T) {
	db := openSQLite(t)
	for _, q := range []string{
		`CREATE TABLE t1 (id INTEGER PRIMARY KEY, name TEXT NOT NULL, num INTEGER DEFAULT 5)`,
		`CREATE TABLE t2 (a int)`,
		`CREATE VIEW v1 AS SELECT id, name FROM t1`,
	} {
		if _, err := db.Exec(q); err != nil {
			t.Fatalf("建表失败 %q: %v", q, err)
		}
	}

	dbs, err := ListDatabases(db, datasource.TypeSQLite)
	if err != nil {
		t.Fatalf("ListDatabases: %v", err)
	}
	if len(dbs) != 1 || dbs[0] != "main" {
		t.Fatalf("SQLite 库列表应为 [main]，实际 %v", dbs)
	}

	tables, err := ListTables(db, datasource.TypeSQLite, "main")
	if err != nil {
		t.Fatalf("ListTables: %v", err)
	}
	var names []string
	for _, tb := range tables {
		names = append(names, tb.Name)
	}
	// sqlite_sequence 被 NOT LIKE 'sqlite_%' 排除
	if strings.Join(names, ",") != "t1,t2,v1" {
		t.Fatalf("表列表应为 t1,t2,v1，实际 %v", names)
	}
	if tables[0].Type != "table" || tables[2].Type != "view" {
		t.Fatalf("t1 应为 table、v1 应为 view，实际 %v", tables)
	}

	cols, err := ListColumns(db, datasource.TypeSQLite, "main", "t1")
	if err != nil {
		t.Fatalf("ListColumns: %v", err)
	}
	if len(cols) != 3 {
		t.Fatalf("t1 应有 3 列，实际 %d", len(cols))
	}
	idCol, nameCol, numCol := cols[0], cols[1], cols[2]
	if idCol.Name != "id" || idCol.Key != "PRI" {
		t.Fatalf("id 列应为主键，实际 %+v", idCol)
	}
	if !strings.Contains(strings.ToUpper(nameCol.Type), "TEXT") || nameCol.Nullable {
		t.Fatalf("name 列应为 NOT NULL TEXT，实际 %+v", nameCol)
	}
	if numCol.Default == nil || *numCol.Default != "5" {
		t.Fatalf("num 列默认值应为 5，实际 %+v", numCol)
	}

	// 外部新建/删除对象后重新查询可见（对应树的刷新）
	if _, err := db.Exec(`CREATE TABLE t3 (b TEXT)`); err != nil {
		t.Fatalf("建 t3 失败: %v", err)
	}
	tables, err = ListTables(db, datasource.TypeSQLite, "main")
	if err != nil {
		t.Fatalf("刷新 ListTables: %v", err)
	}
	found := false
	for _, tb := range tables {
		if tb.Name == "t3" {
			found = true
		}
	}
	if !found {
		t.Fatalf("建 t3 后刷新应可见，实际 %v", tables)
	}

	if _, err := db.Exec(`DROP VIEW v1`); err != nil {
		t.Fatalf("删视图失败: %v", err)
	}
	tables, err = ListTables(db, datasource.TypeSQLite, "main")
	if err != nil {
		t.Fatalf("删视图后刷新失败: %v", err)
	}
	for _, tb := range tables {
		if tb.Name == "v1" {
			t.Fatalf("删视图后刷新不应再出现 v1，实际 %v", tables)
		}
	}
}

// TestMySQLMeta 对远程测试库验证 MySQL 方言查询，环境变量见 docs/dev-test-db.md
func TestMySQLMeta(t *testing.T) {
	host := os.Getenv("ECHOPENDB_TEST_MYSQL_HOST")
	if host == "" {
		t.Skip("未设置 ECHOPENDB_TEST_MYSQL_HOST，跳过远程 MySQL 元数据测试")
	}
	port := 3306
	if p := os.Getenv("ECHOPENDB_TEST_MYSQL_PORT"); p != "" {
		n, err := strconv.Atoi(p)
		if err != nil {
			t.Fatalf("端口环境变量非法: %v", err)
		}
		port = n
	}
	ds := datasource.DataSource{
		Type:     datasource.TypeMySQL,
		Host:     host,
		Port:     port,
		User:     os.Getenv("ECHOPENDB_TEST_MYSQL_USER"),
		Password: os.Getenv("ECHOPENDB_TEST_MYSQL_PASSWORD"),
		Database: os.Getenv("ECHOPENDB_TEST_MYSQL_DB"),
	}
	db, err := sql.Open(ds.DriverName(), ds.DSN())
	if err != nil {
		t.Fatalf("打开连接失败: %v", err)
	}
	t.Cleanup(func() { db.Close() })

	dbs, err := ListDatabases(db, ds.Type)
	if err != nil {
		t.Fatalf("ListDatabases: %v", err)
	}
	found := false
	for _, name := range dbs {
		if name == ds.Database {
			found = true
		}
	}
	if !found {
		t.Fatalf("库列表应包含 %s，实际 %v", ds.Database, dbs)
	}

	if _, err := db.Exec(`CREATE TABLE IF NOT EXISTS _meta_check (id INT PRIMARY KEY, nm VARCHAR(20) NULL COMMENT '名称')`); err != nil {
		t.Fatalf("建表失败: %v", err)
	}
	t.Cleanup(func() {
		db.Exec(`DROP TABLE IF EXISTS _meta_check`)
	})

	tables, err := ListTables(db, ds.Type, ds.Database)
	if err != nil {
		t.Fatalf("ListTables: %v", err)
	}
	found = false
	for _, tb := range tables {
		if tb.Name == "_meta_check" {
			found = true
			if tb.Type != "table" {
				t.Fatalf("_meta_check 应为 table，实际 %s", tb.Type)
			}
		}
	}
	if !found {
		t.Fatalf("表列表应包含 _meta_check，实际 %v", tables)
	}

	cols, err := ListColumns(db, ds.Type, ds.Database, "_meta_check")
	if err != nil {
		t.Fatalf("ListColumns: %v", err)
	}
	if len(cols) != 2 {
		t.Fatalf("_meta_check 应有 2 列，实际 %d", len(cols))
	}
	if cols[0].Name != "id" || cols[0].Key != "PRI" || cols[0].Nullable {
		t.Fatalf("id 列信息不符: %+v", cols[0])
	}
	if cols[1].Name != "nm" || cols[1].Comment != "名称" || !cols[1].Nullable {
		t.Fatalf("nm 列信息不符: %+v", cols[1])
	}
}
