package ddl

import (
	"strings"
	"testing"
)

func spec(name, typ string, opts ...func(*ColSpec)) ColSpec {
	c := ColSpec{Name: name, Type: typ}
	for _, o := range opts {
		o(&c)
	}
	return c
}

func notNull(c *ColSpec)     { c.Nullable = false }
func nullableCol(c *ColSpec) { c.Nullable = true }
func autoInc(c *ColSpec)     { c.Auto = true }
func withPK(c *ColSpec)      { c.PK = true }
func def(v string) func(*ColSpec) {
	return func(c *ColSpec) { c.Default = v }
}
func comment(v string) func(*ColSpec) {
	return func(c *ColSpec) { c.Comment = v }
}

func TestBuildCreateMySQL(t *testing.T) {
	got, err := Build(Request{
		Mysql:   true,
		Table:   "user",
		Comment: "用户表",
		Columns: []ColSpec{
			spec("id", "INT", notNull, autoInc, withPK),
			spec("name", "VARCHAR(50)", notNull, comment("姓名;含引号'")),
			spec("status", "TINYINT", nullableCol, def("0")),
		},
	})
	if err != nil {
		t.Fatalf("Build: %v", err)
	}
	want := "CREATE TABLE `user` (\n" +
		"  `id` INT NOT NULL AUTO_INCREMENT,\n" +
		"  `name` VARCHAR(50) NOT NULL COMMENT '姓名;含引号''',\n" +
		"  `status` TINYINT DEFAULT 0,\n" +
		"  PRIMARY KEY (`id`)\n" +
		") COMMENT='用户表';"
	if got != want {
		t.Fatalf("建表 DDL 不符:\n得到:\n%s\n期望:\n%s", got, want)
	}
}

func TestBuildCreateSQLite(t *testing.T) {
	got, err := Build(Request{
		Table: "t",
		Columns: []ColSpec{
			spec("id", "INTEGER", notNull, withPK),
			spec("a", "TEXT", notNull),
			spec("b", "TEXT", nullableCol),
		},
	})
	if err != nil {
		t.Fatalf("Build: %v", err)
	}
	// SQLite 无 AUTO_INCREMENT 关键字（INTEGER PRIMARY KEY 即自增）、无列注释
	want := "CREATE TABLE \"t\" (\n" +
		"  \"id\" INTEGER NOT NULL,\n" +
		"  \"a\" TEXT NOT NULL,\n" +
		"  \"b\" TEXT,\n" +
		"  PRIMARY KEY (\"id\")\n" +
		");"
	if got != want {
		t.Fatalf("建表 DDL 不符:\n得到:\n%s\n期望:\n%s", got, want)
	}
}

func TestBuildValidation(t *testing.T) {
	cases := []struct {
		name string
		req  Request
		want string
	}{
		{"表名为空", Request{Table: "  "}, "表名不能为空"},
		{"没有列", Request{Table: "t"}, "至少需要一列"},
		{
			"列名重复", Request{Table: "t", Columns: []ColSpec{
				spec("a", "INT"), spec("a", "INT"),
			}}, "列名重复：a",
		},
		{
			"类型为空", Request{Table: "t", Columns: []ColSpec{
				{Name: "a", Type: " "},
			}}, "列 a 的类型不能为空",
		},
	}
	for _, c := range cases {
		if _, err := Build(c.req); err == nil || err.Error() != c.want {
			t.Fatalf("%s: 期望错误 %q，实际 %v", c.name, c.want, err)
		}
	}
}

func orig(n, typ string, nullable bool) OrigCol {
	return OrigCol{Name: n, Type: typ, Nullable: nullable}
}

func TestBuildAlterMySQL(t *testing.T) {
	id := orig("id", "int", false)
	name := orig("name", "varchar(50)", false)
	got, err := Build(Request{
		Alter: true, Mysql: true, Table: "t",
		OrigColumns: []OrigCol{id, name, orig("memo", "text", true)},
		Columns: []ColSpec{
			// id：大小写不同但归一化后一致，不应生成 MODIFY
			{Name: "id", Type: "INT", Orig: &id},
			// name：改名 → CHANGE
			{Name: "nick", Type: "varchar(50)", Orig: &name},
			// 新列 → ADD
			spec("age", "INT", def("0")),
			// memo 被删除 → DROP
		},
	})
	if err != nil {
		t.Fatalf("Build: %v", err)
	}
	want := "ALTER TABLE `t` CHANGE COLUMN `name` `nick` varchar(50) NOT NULL;\n" +
		"ALTER TABLE `t` ADD COLUMN `age` INT NOT NULL DEFAULT 0;\n" +
		"ALTER TABLE `t` DROP COLUMN `memo`;"
	if got != want {
		t.Fatalf("改表 DDL 不符:\n得到:\n%s\n期望:\n%s", got, want)
	}
}

func TestBuildAlterModifyMySQL(t *testing.T) {
	name := orig("name", "varchar(50)", true)
	got, err := Build(Request{
		Alter: true, Mysql: true, Table: "t",
		OrigColumns: []OrigCol{name},
		Columns: []ColSpec{
			{Name: "name", Type: "varchar(100)", Nullable: false, Orig: &name},
		},
	})
	if err != nil {
		t.Fatalf("Build: %v", err)
	}
	if got != "ALTER TABLE `t` MODIFY COLUMN `name` varchar(100) NOT NULL;" {
		t.Fatalf("MODIFY 语句不符: %s", got)
	}
}

func TestBuildAlterSQLite(t *testing.T) {
	id := orig("id", "INTEGER", false)
	// 改名 + 新增 + 删除：SQLite 支持
	got, err := Build(Request{
		Alter: true, Table: "t",
		OrigColumns: []OrigCol{id, orig("memo", "TEXT", true)},
		Columns: []ColSpec{
			{Name: "id2", Type: "INTEGER", Orig: &id},
			spec("age", "INT"),
		},
	})
	if err != nil {
		t.Fatalf("Build: %v", err)
	}
	want := "ALTER TABLE \"t\" RENAME COLUMN \"id\" TO \"id2\";\n" +
		"ALTER TABLE \"t\" ADD COLUMN \"age\" INT NOT NULL;\n" +
		"ALTER TABLE \"t\" DROP COLUMN \"memo\";"
	if got != want {
		t.Fatalf("SQLite 改表 DDL 不符:\n得到:\n%s\n期望:\n%s", got, want)
	}

	// 修改列属性：SQLite 不支持，必须报错
	nm := orig("nm", "TEXT", true)
	if _, err := Build(Request{
		Alter: true, Table: "t",
		OrigColumns: []OrigCol{nm},
		Columns:     []ColSpec{{Name: "nm", Type: "TEXT", Orig: &nm, Nullable: false}},
	}); err == nil || !strings.Contains(err.Error(), "SQLite 不支持修改列属性") {
		t.Fatalf("SQLite 改列属性应报错，实际 %v", err)
	}
}

func TestBuildAlterNoChange(t *testing.T) {
	id := orig("id", "int", false)
	if _, err := Build(Request{
		Alter: true, Mysql: true, Table: "t",
		OrigColumns: []OrigCol{id},
		Columns:     []ColSpec{{Name: "id", Type: "int", Orig: &id}},
	}); err == nil || err.Error() != "未检测到变更" {
		t.Fatalf("无变更应报错，实际 %v", err)
	}
}

func refTo(table, col string) func(*ColSpec) {
	return func(c *ColSpec) { c.FK = &FKSpec{RefTable: table, RefColumn: col} }
}

func TestBuildStrictValidation(t *testing.T) {
	cases := []struct {
		name string
		req  Request
		want string
	}{
		{
			"自增非整数", Request{Mysql: true, Table: "t", Columns: []ColSpec{
				spec("id", "VARCHAR(20)", autoInc, withPK),
			}}, "列 id：自增只能用于整数类型（TINYINT/SMALLINT/MEDIUMINT/INT/BIGINT）",
		},
		{
			"自增未挂主键", Request{Mysql: true, Table: "t", Columns: []ColSpec{
				spec("id", "INT", autoInc),
			}}, "列 id：自增列必须同时勾选主键",
		},
		{
			"多个自增", Request{Mysql: true, Table: "t", Columns: []ColSpec{
				spec("a", "INT", autoInc, withPK), spec("b", "BIGINT", autoInc, withPK),
			}}, "一张表只能有一个自增列（a、b 都勾了自增）",
		},
		{
			"SQLite 勾自增", Request{Table: "t", Columns: []ColSpec{
				spec("id", "INTEGER", autoInc, withPK),
			}}, "列 id：SQLite 的自增由 INTEGER PRIMARY KEY 隐式提供，不能勾选自增",
		},
		{
			"TEXT 主键", Request{Mysql: true, Table: "t", Columns: []ColSpec{
				spec("id", "TEXT", withPK),
			}}, "列 id：MySQL 的 TEXT/BLOB/JSON 类型不能做主键",
		},
		{
			"JSON 主键", Request{Mysql: true, Table: "t", Columns: []ColSpec{
				spec("id", "JSON", withPK),
			}}, "列 id：MySQL 的 TEXT/BLOB/JSON 类型不能做主键",
		},
		{
			"外键半选", Request{Mysql: true, Table: "t", Columns: []ColSpec{
				spec("a", "INT", func(c *ColSpec) { c.FK = &FKSpec{RefTable: "u"} }),
			}}, "列 a：外键要同时选择引用表和引用列（只清一边请把两边都清掉）",
		},
		{
			"SQLite 改表加外键", Request{Alter: true, Table: "t", OrigColumns: []OrigCol{orig("id", "INTEGER", false)},
				Columns: []ColSpec{
					{Name: "id", Type: "INTEGER", Orig: nil},
					spec("a", "INT", refTo("u", "id")),
				}}, "列 a：SQLite 不支持改表添加外键，请在建表时定义",
		},
	}
	for _, c := range cases {
		if _, err := Build(c.req); err == nil || err.Error() != c.want {
			t.Fatalf("%s: 期望错误 %q，实际 %v", c.name, c.want, err)
		}
	}
}

func TestBuildCreateForeignKey(t *testing.T) {
	// MySQL：外键子句在主键之后；主键列即使勾了可空也强制 NOT NULL
	got, err := Build(Request{Mysql: true, Table: "card", Columns: []ColSpec{
		spec("id", "INT", autoInc, withPK),
		spec("code", "INT", withPK, nullableCol),
		spec("user_id", "INT", nullableCol, refTo("user", "id")),
	}})
	if err != nil {
		t.Fatalf("Build: %v", err)
	}
	want := "CREATE TABLE `card` (\n" +
		"  `id` INT NOT NULL AUTO_INCREMENT,\n" +
		"  `code` INT NOT NULL,\n" +
		"  `user_id` INT,\n" +
		"  PRIMARY KEY (`id`, `code`),\n" +
		"  FOREIGN KEY (`user_id`) REFERENCES `user` (`id`)\n" +
		");"
	if got != want {
		t.Fatalf("建表外键 DDL 不符:\n得到:\n%s\n期望:\n%s", got, want)
	}
	// SQLite 建表同样支持外键；自引用（引用本表）合法
	got, err = Build(Request{Table: "node", Columns: []ColSpec{
		spec("id", "INTEGER", withPK),
		spec("parent_id", "INTEGER", refTo("node", "id")),
	}})
	if err != nil {
		t.Fatalf("Build(SQLite): %v", err)
	}
	if !strings.Contains(got, `FOREIGN KEY ("parent_id") REFERENCES "node" ("id")`) {
		t.Fatalf("SQLite 外键子句缺失: %s", got)
	}
}

func TestBuildAlterForeignKey(t *testing.T) {
	id := orig("id", "int", false)
	got, err := Build(Request{Alter: true, Mysql: true, Table: "t", OrigColumns: []OrigCol{id},
		Columns: []ColSpec{
			{Name: "id", Type: "int", Orig: &id},
			spec("user_id", "INT", nullableCol, refTo("user", "id")),
		},
	})
	if err != nil {
		t.Fatalf("Build: %v", err)
	}
	// ADD FOREIGN KEY 必须跟在 ADD COLUMN 之后（引用列先存在）
	want := "ALTER TABLE `t` ADD COLUMN `user_id` INT;\n" +
		"ALTER TABLE `t` ADD FOREIGN KEY (`user_id`) REFERENCES `user` (`id`);"
	if got != want {
		t.Fatalf("改表外键 DDL 不符:\n得到:\n%s\n期望:\n%s", got, want)
	}
}

func TestBuildCreatePostgres(t *testing.T) {
	got, err := Build(Request{
		Dialect: DialectPostgres,
		Table:   "users",
		Comment: "用户表",
		Columns: []ColSpec{
			spec("id", "BIGINT", notNull, autoInc, withPK),
			spec("name", "VARCHAR(50)", notNull, comment("姓名")),
			spec("status", "INTEGER", nullableCol, def("0")),
		},
	})
	if err != nil {
		t.Fatalf("Build: %v", err)
	}
	want := "CREATE TABLE \"users\" (\n" +
		"  \"id\" BIGINT NOT NULL GENERATED BY DEFAULT AS IDENTITY,\n" +
		"  \"name\" VARCHAR(50) NOT NULL,\n" +
		"  \"status\" INTEGER DEFAULT 0,\n" +
		"  PRIMARY KEY (\"id\")\n" +
		");\n" +
		"COMMENT ON TABLE \"users\" IS '用户表';\n" +
		"COMMENT ON COLUMN \"users\".\"name\" IS '姓名';"
	if got != want {
		t.Fatalf("PG 建表 DDL 不符:\n得到:\n%s\n期望:\n%s", got, want)
	}
}

// PG 自增不要求挂主键（与 MySQL 的差异点）；MySQL 仍强制要求
func TestBuildPostgresAutoNoPk(t *testing.T) {
	if _, err := Build(Request{
		Dialect: DialectPostgres,
		Table:   "t",
		Columns: []ColSpec{spec("id", "BIGINT", notNull, autoInc)},
	}); err != nil {
		t.Fatalf("PG 自增列不挂主键应放行: %v", err)
	}
	if _, err := Build(Request{
		Dialect: DialectMysql,
		Table:   "t",
		Columns: []ColSpec{spec("id", "INT", notNull, autoInc)},
	}); err == nil {
		t.Fatal("MySQL 自增列不挂主键应报错")
	}
}

func TestBuildAlterPostgres(t *testing.T) {
	got, err := Build(Request{
		Dialect: DialectPostgres,
		Alter:   true,
		Table:   "t",
		Columns: []ColSpec{
			{
				Name: "a", Type: "VARCHAR(80)", Nullable: true, Default: "'x'", Comment: "备注",
				Orig: &OrigCol{Name: "a", Type: "VARCHAR(50)", Nullable: true, Default: "'x'", Comment: ""},
			},
			{
				Name: "b", Type: "INTEGER", Nullable: false,
				Orig: &OrigCol{Name: "b", Type: "INTEGER", Nullable: false, Default: "1"},
			},
		},
	})
	if err != nil {
		t.Fatalf("Build: %v", err)
	}
	want := strings.Join([]string{
		`ALTER TABLE "t" ALTER COLUMN "a" TYPE VARCHAR(80);`,
		`COMMENT ON COLUMN "t"."a" IS '备注';`,
		`ALTER TABLE "t" ALTER COLUMN "b" DROP DEFAULT;`,
	}, "\n")
	if got != want {
		t.Fatalf("PG 改表 DDL 不符:\n得到:\n%s\n期望:\n%s", got, want)
	}
}

// 改名与改属性可同时发生：先 RENAME 再补属性 ALTER，缺一不可（回归：曾只发 RENAME）
func TestBuildAlterPostgresRenameWithAttrs(t *testing.T) {
	got, err := Build(Request{
		Dialect: DialectPostgres,
		Alter:   true,
		Table:   "t",
		Columns: []ColSpec{
			{
				Name: "name2", Type: "VARCHAR(120)", Nullable: false, Comment: "新注释",
				Orig: &OrigCol{Name: "name", Type: "TEXT", Nullable: false, Comment: "旧注释"},
			},
			{Name: "id", Type: "BIGINT", Nullable: false, PK: true, Orig: &OrigCol{Name: "id", Type: "BIGINT", Nullable: false}},
		},
		OrigColumns: []OrigCol{
			{Name: "name", Type: "TEXT", Nullable: false, Comment: "旧注释"},
			{Name: "id", Type: "BIGINT", Nullable: false},
		},
	})
	if err != nil {
		t.Fatalf("Build: %v", err)
	}
	want := strings.Join([]string{
		`ALTER TABLE "t" RENAME COLUMN "name" TO "name2";`,
		`ALTER TABLE "t" ALTER COLUMN "name2" TYPE VARCHAR(120);`,
		`COMMENT ON COLUMN "t"."name2" IS '新注释';`,
	}, "\n")
	if got != want {
		t.Fatalf("改名+改属性 DDL 不符:\n得到:\n%s\n期望:\n%s", got, want)
	}
}

// PG 新增列的注释生成独立 COMMENT ON 语句
func TestBuildAlterPostgresAddColumnWithComment(t *testing.T) {
	got, err := Build(Request{
		Dialect: DialectPostgres,
		Alter:   true,
		Table:   "t",
		Columns: []ColSpec{
			{Name: "id", Type: "BIGINT", Nullable: false, Orig: &OrigCol{Name: "id", Type: "BIGINT", Nullable: false}},
			{Name: "tag", Type: "TEXT", Nullable: true, Comment: "标签"},
		},
		OrigColumns: []OrigCol{{Name: "id", Type: "BIGINT", Nullable: false}},
	})
	if err != nil {
		t.Fatalf("Build: %v", err)
	}
	want := strings.Join([]string{
		`ALTER TABLE "t" ADD COLUMN "tag" TEXT;`,
		`COMMENT ON COLUMN "t"."tag" IS '标签';`,
	}, "\n")
	if got != want {
		t.Fatalf("新列注释 DDL 不符:\n得到:\n%s\n期望:\n%s", got, want)
	}
}

// PG 自增只认 PG 整数类型：TINYINT/MEDIUMINT 是 MySQL 专有，不能带出 identity
func TestBuildPostgresAutoRejectsMysqlOnlyInts(t *testing.T) {
	for _, typ := range []string{"TINYINT", "MEDIUMINT"} {
		if _, err := Build(Request{
			Dialect: DialectPostgres,
			Table:   "t",
			Columns: []ColSpec{spec("id", typ, notNull, autoInc, withPK)},
		}); err == nil {
			t.Fatalf("PG 的 %s 自增应报错", typ)
		}
	}
	if _, err := Build(Request{
		Dialect: DialectPostgres,
		Table:   "t",
		Columns: []ColSpec{spec("id", "SMALLINT", notNull, autoInc)},
	}); err != nil {
		t.Fatalf("PG SMALLINT 自增应放行: %v", err)
	}
}
