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

func TestSQLiteTableColumns(t *testing.T) {
	db := openSQLite(t)
	for _, q := range []string{
		`CREATE TABLE t1 (id INTEGER PRIMARY KEY, name TEXT)`,
		`CREATE VIEW v1 AS SELECT id FROM t1`,
	} {
		if _, err := db.Exec(q); err != nil {
			t.Fatalf("建表失败 %q: %v", q, err)
		}
	}
	m, err := TableColumns(db, datasource.TypeSQLite, "main")
	if err != nil {
		t.Fatalf("TableColumns: %v", err)
	}
	if strings.Join(m["t1"], ",") != "id,name" || strings.Join(m["v1"], ",") != "id" {
		t.Fatalf("表→列映射不符：t1=%v v1=%v", m["t1"], m["v1"])
	}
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

	// DROP 保证结构是本测试定义的版本（旧运行的表可能没有索引）
	if _, err := db.Exec(`DROP TABLE IF EXISTS _meta_check`); err != nil {
		t.Fatalf("清理旧表失败: %v", err)
	}
	if _, err := db.Exec(`CREATE TABLE _meta_check (
		id INT AUTO_INCREMENT PRIMARY KEY,
		nm VARCHAR(20) NULL COMMENT '名称',
		KEY idx_nm (nm))`); err != nil {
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
	if !strings.Contains(cols[0].Extra, "auto_increment") {
		t.Fatalf("id 列 Extra 应含 auto_increment，实际 %q", cols[0].Extra)
	}
	if cols[1].Name != "nm" || cols[1].Comment != "名称" || !cols[1].Nullable {
		t.Fatalf("nm 列信息不符: %+v", cols[1])
	}

	idx, err := ListIndexes(db, ds.Type, ds.Database, "_meta_check")
	if err != nil {
		t.Fatalf("ListIndexes: %v", err)
	}
	var primary, idxNm IndexInfo
	for _, ix := range idx {
		switch ix.Name {
		case "PRIMARY":
			primary = ix
		case "idx_nm":
			idxNm = ix
		}
	}
	if !primary.Primary || !primary.Unique || strings.Join(primary.Columns, ",") != "id" || primary.Type != "BTREE" {
		t.Fatalf("PRIMARY 索引不符: %+v", primary)
	}
	if idxNm.Name == "" || idxNm.Unique || strings.Join(idxNm.Columns, ",") != "nm" {
		t.Fatalf("idx_nm 索引不符: %+v", idxNm)
	}

	ddl, err := TableDDL(db, ds.Type, ds.Database, "_meta_check")
	if err != nil {
		t.Fatalf("TableDDL: %v", err)
	}
	if !strings.Contains(ddl, "CREATE TABLE `_meta_check`") || !strings.Contains(ddl, "idx_nm") {
		t.Fatalf("建表 DDL 不符: %s", ddl)
	}

	colls, err := ListCollations(db)
	if err != nil {
		t.Fatalf("ListCollations: %v", err)
	}
	utf8mb4Default := ""
	for _, c := range colls {
		if c.Charset == "utf8mb4" && c.Name == "utf8mb4_0900_ai_ci" {
			// MySQL 8 的 utf8mb4 默认排序规则，且必须带默认标记
			if !c.Default {
				t.Fatalf("utf8mb4_0900_ai_ci 应为默认排序规则: %+v", c)
			}
			utf8mb4Default = c.Name
		}
	}
	if utf8mb4Default == "" {
		t.Fatalf("排序规则列表应包含 utf8mb4_0900_ai_ci，共 %d 条", len(colls))
	}
}

func TestSQLiteIndexAndDDL(t *testing.T) {
	db := openSQLite(t)
	for _, q := range []string{
		`CREATE TABLE t1 (id INTEGER PRIMARY KEY, a TEXT NOT NULL, b TEXT)`,
		`CREATE UNIQUE INDEX idx_a ON t1(a)`,
		`CREATE INDEX idx_ab ON t1(a, b)`,
		`CREATE TABLE tt (x TEXT, y TEXT, PRIMARY KEY (x, y))`,
		`CREATE VIEW v1 AS SELECT a FROM t1`,
	} {
		if _, err := db.Exec(q); err != nil {
			t.Fatalf("建对象失败 %q: %v", q, err)
		}
	}

	idx, err := ListIndexes(db, datasource.TypeSQLite, "main", "t1")
	if err != nil {
		t.Fatalf("ListIndexes: %v", err)
	}
	// idx_a 唯一单列；idx_ab 非唯一双列
	var a, ab IndexInfo
	for _, ix := range idx {
		switch ix.Name {
		case "idx_a":
			a = ix
		case "idx_ab":
			ab = ix
		}
	}
	if a.Name == "" || !a.Unique || strings.Join(a.Columns, ",") != "a" {
		t.Fatalf("idx_a 不符: %+v", a)
	}
	if ab.Name == "" || ab.Unique || strings.Join(ab.Columns, ",") != "a,b" {
		t.Fatalf("idx_ab 不符: %+v", ab)
	}

	// 复合主键表：origin='pk' 的自动索引
	idx, err = ListIndexes(db, datasource.TypeSQLite, "main", "tt")
	if err != nil {
		t.Fatalf("ListIndexes(tt): %v", err)
	}
	if len(idx) != 1 || !idx[0].Primary || strings.Join(idx[0].Columns, ",") != "x,y" {
		t.Fatalf("tt 主键索引不符: %+v", idx)
	}

	// 视图无索引，不报错
	idx, err = ListIndexes(db, datasource.TypeSQLite, "main", "v1")
	if err != nil || len(idx) != 0 {
		t.Fatalf("视图索引应为空且不报错: %v %v", idx, err)
	}

	ddl, err := TableDDL(db, datasource.TypeSQLite, "main", "t1")
	if err != nil {
		t.Fatalf("TableDDL: %v", err)
	}
	if !strings.Contains(ddl, "CREATE TABLE t1") || !strings.Contains(ddl, `b TEXT`) || !strings.HasSuffix(ddl, ";") {
		t.Fatalf("t1 DDL 不符: %s", ddl)
	}
	ddl, err = TableDDL(db, datasource.TypeSQLite, "main", "v1")
	if err != nil {
		t.Fatalf("TableDDL(视图): %v", err)
	}
	if !strings.Contains(ddl, "CREATE VIEW v1") {
		t.Fatalf("视图 DDL 不符: %s", ddl)
	}
}

func TestSQLiteForeignKeys(t *testing.T) {
	db := openSQLite(t)
	for _, q := range []string{
		`CREATE TABLE user (id INTEGER PRIMARY KEY, email TEXT)`,
		`CREATE TABLE addr (user_id INTEGER NOT NULL, code TEXT NOT NULL, PRIMARY KEY (user_id, code))`,
		// 显式引用列 + 隐式引用父表主键 + 复合外键，三条外键
		`CREATE TABLE card (
			id INTEGER PRIMARY KEY,
			owner INTEGER REFERENCES user(id),
			addr_user INTEGER, addr_code TEXT,
			plain_user INTEGER,
			FOREIGN KEY (addr_user, addr_code) REFERENCES addr (user_id, code),
			FOREIGN KEY (plain_user) REFERENCES user
		)`,
	} {
		if _, err := db.Exec(q); err != nil {
			t.Fatalf("建表失败 %q: %v", q, err)
		}
	}
	fks, err := ListForeignKeys(db, datasource.TypeSQLite, "main", "card")
	if err != nil {
		t.Fatalf("ListForeignKeys: %v", err)
	}
	byCol := map[string]ForeignKey{}
	for _, fk := range fks {
		byCol[strings.Join(fk.Columns, ",")] = fk
	}
	if len(fks) != 3 {
		t.Fatalf("card 应有 3 条外键，实际 %d: %+v", len(fks), fks)
	}
	fk := byCol["owner"]
	if fk.RefTable != "user" || strings.Join(fk.RefColumns, ",") != "id" || fk.RefSchema != "main" {
		t.Fatalf("显式引用列外键不符: %+v", fk)
	}
	fk = byCol["plain_user"]
	if fk.RefTable != "user" || strings.Join(fk.RefColumns, ",") != "id" {
		t.Fatalf("隐式引用主键未解析: %+v", fk)
	}
	fk = byCol["addr_user,addr_code"]
	if fk.RefTable != "addr" || strings.Join(fk.RefColumns, ",") != "user_id,code" {
		t.Fatalf("复合外键列序不符: %+v", fk)
	}
	// 无外键的表与视图：空列表不报错
	fks, err = ListForeignKeys(db, datasource.TypeSQLite, "main", "user")
	if err != nil || len(fks) != 0 {
		t.Fatalf("user 外键应为空且不报错: %v %v", fks, err)
	}
}
