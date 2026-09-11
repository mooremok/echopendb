package sqlrun

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	_ "github.com/go-sql-driver/mysql"
	_ "modernc.org/sqlite"
)

func TestSplit(t *testing.T) {
	cases := []struct {
		name string
		in   string
		want []string
	}{
		{"多条", "SELECT 1; SELECT 2", []string{"SELECT 1", "SELECT 2"}},
		{"分号在字符串里", `SELECT 'a;b'`, []string{`SELECT 'a;b'`}},
		{"字符串反斜杠转义", `INSERT INTO t VALUES ('it\'s;')`, []string{`INSERT INTO t VALUES ('it\'s;')`}},
		{"引号双写转义", "SELECT 'a''b;c'", []string{"SELECT 'a''b;c'"}},
		{"反引号标识符", "SELECT `a;b` FROM t", []string{"SELECT `a;b` FROM t"}},
		{"行注释吞分号", "SELECT 1 -- x; y\n; SELECT 2", []string{"SELECT 1 -- x; y", "SELECT 2"}},
		{"井号注释", "SELECT 1 # c; d\n; SELECT 2", []string{"SELECT 1 # c; d", "SELECT 2"}},
		{"块注释吞分号", "/* a; b */ SELECT 1", []string{"/* a; b */ SELECT 1"}},
		{"注释不误判减号", "SELECT 1--1;", []string{"SELECT 1--1"}},
		{"纯注释不算语句", "-- only comment\n; SELECT 1", []string{"SELECT 1"}},
		{"空输入与空语句", "  ;;; \n\t ", nil},
		{"末尾无分号", "SELECT 1", []string{"SELECT 1"}},
		{"PG 美元引号吞分号", "SELECT $$a;b$$", []string{"SELECT $$a;b$$"}},
		{"PG 带标签美元引号", "SELECT $fn$body; SELECT 1; $fn$", []string{"SELECT $fn$body; SELECT 1; $fn$"}},
		{"参数占位不被当美元引号", "SELECT $1, $2; SELECT 3", []string{"SELECT $1, $2", "SELECT 3"}},
	}
	for _, c := range cases {
		got := Split(c.in)
		if len(got) != len(c.want) {
			t.Errorf("%s: 条数 want %d got %d: %q", c.name, len(c.want), len(got), got)
			continue
		}
		for i := range got {
			if got[i] != c.want[i] {
				t.Errorf("%s[%d]: want %q got %q", c.name, i, c.want[i], got[i])
			}
		}
	}
}

func TestIsQuery(t *testing.T) {
	cases := []struct {
		in   string
		want bool
	}{
		{"SELECT 1", true},
		{"  select 1", true},
		{"(SELECT 1)", true},
		{"SHOW TABLES", true},
		{"PRAGMA table_info(t)", true},
		{"explain select 1", true},
		{"INSERT INTO t VALUES (1)", false},
		{"UPDATE t SET a=1", false},
		{"CREATE TABLE t (a INT)", false},
	}
	for _, c := range cases {
		if got := isQuery(c.in); got != c.want {
			t.Errorf("isQuery(%q) = %v, want %v", c.in, got, c.want)
		}
	}
}

func openSQLite(t *testing.T) *sql.DB {
	t.Helper()
	db, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	return db
}

func TestRunSQLite(t *testing.T) {
	db := openSQLite(t)
	results := Run(db, `
		CREATE TABLE p (id INTEGER PRIMARY KEY, name TEXT, note TEXT);
		INSERT INTO p (name, note) VALUES ('中文;含分号', NULL), ('b', 'x');
		SELECT id, name, note FROM p ORDER BY id;
	`)
	if len(results) != 3 {
		t.Fatalf("应有 3 条结果: %+v", results)
	}
	if results[0].Error != "" || results[0].Affected != 0 {
		t.Fatalf("建表结果异常: %+v", results[0])
	}
	ins := results[1]
	if ins.Error != "" || ins.Affected != 2 || ins.LastInsertID != 2 {
		t.Fatalf("插入结果不符: %+v", ins)
	}
	q := results[2]
	if q.Error != "" || len(q.Columns) != 3 || len(q.Rows) != 2 {
		t.Fatalf("查询结果不符: %+v", q)
	}
	if q.Rows[0][0] != int64(1) || q.Rows[0][1] != "中文;含分号" || q.Rows[0][2] != nil {
		t.Fatalf("行数据不符: %+v", q.Rows)
	}
}

func TestRunStopsOnError(t *testing.T) {
	db := openSQLite(t)
	results := Run(db, "CREATE TABLE q (v INT); INSERT INTO no_such_table VALUES (1); INSERT INTO q VALUES (42);")
	if len(results) != 2 {
		t.Fatalf("失败即停应只有 2 条结果: %+v", results)
	}
	if results[1].Error == "" {
		t.Fatal("第二条应有错误信息")
	}
	var n int
	if err := db.QueryRow("SELECT count(*) FROM q").Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Fatalf("失败后不应继续执行第三条，q 应为空: %d", n)
	}
}

func TestRunTruncates(t *testing.T) {
	db := openSQLite(t)
	if _, err := db.Exec("CREATE TABLE big (v INT)"); err != nil {
		t.Fatal(err)
	}
	var sb strings.Builder
	sb.WriteString("INSERT INTO big (v) VALUES (0)")
	for i := 1; i <= MaxRows+5; i++ {
		sb.WriteString(", (")
		sb.WriteString(strconv.Itoa(i))
		sb.WriteString(")")
	}
	results := Run(db, sb.String())
	if results[0].Error != "" {
		t.Fatal(results[0].Error)
	}
	q := Run(db, "SELECT v FROM big ORDER BY v")[0]
	if q.Error != "" || len(q.Rows) != MaxRows || !q.Truncated {
		t.Fatalf("应截断到 %d 行并标记 truncated: rows=%d truncated=%v err=%s",
			MaxRows, len(q.Rows), q.Truncated, q.Error)
	}
}

// TestRunMySQL 依赖真实远程库，环境变量缺省时跳过（见 docs/dev-test-db.md）
func TestRunMySQL(t *testing.T) {
	host := os.Getenv("ECHOPENDB_TEST_MYSQL_HOST")
	if host == "" {
		t.Skip("未设置 ECHOPENDB_TEST_MYSQL_HOST，跳过远程测试")
	}
	port, err := strconv.Atoi(os.Getenv("ECHOPENDB_TEST_MYSQL_PORT"))
	if err != nil || port <= 0 {
		t.Fatalf("ECHOPENDB_TEST_MYSQL_PORT 非法")
	}
	dsn := fmt.Sprintf("%s:%s@tcp(%s:%d)/%s?charset=utf8mb4",
		os.Getenv("ECHOPENDB_TEST_MYSQL_USER"), os.Getenv("ECHOPENDB_TEST_MYSQL_PASSWORD"),
		host, port, os.Getenv("ECHOPENDB_TEST_MYSQL_DB"))
	db, err := sql.Open("mysql", dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })

	results := Run(db, `
		DROP TABLE IF EXISTS _sqlrun_check;
		CREATE TABLE _sqlrun_check (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(50),
			d DATE, dt DATETIME, tm TIME);
		INSERT INTO _sqlrun_check (name, d, dt, tm)
			VALUES ('a', '2026-08-25', '2026-08-25 10:30:00', '10:30:00'),
			       ('中文;分号', NULL, NULL, NULL);
		SELECT id, name, d, dt, tm FROM _sqlrun_check ORDER BY id;
		SHOW TABLES LIKE '_sqlrun_check';
		INSERT INTO no_such_table_x VALUES (1);
		SELECT 1;
	`)
	if len(results) != 6 {
		t.Fatalf("失败即停应返回前 6 条: %d", len(results))
	}
	for i, r := range results[:5] {
		if r.Error != "" {
			t.Fatalf("第 %d 条不应出错: %s", i+1, r.Error)
		}
	}
	// MySQL 多行插入的 LastInsertID 是本条语句第一个自增值（LAST_INSERT_ID 语义）
	if results[2].Affected != 2 || results[2].LastInsertID != 1 {
		t.Fatalf("插入结果不符: %+v", results[2])
	}
	sel := results[3]
	if len(sel.Rows) != 2 || sel.Rows[1][1] != "中文;分号" {
		t.Fatalf("查询数据不符: %+v", sel.Rows)
	}
	// 时间值必须以库内存储格式原样过桥（数据网格显示与时间编辑器分派都依赖），
	// NULL 保持 nil（JSON null）
	if sel.Rows[0][2] != "2026-08-25" || sel.Rows[0][3] != "2026-08-25 10:30:00" || sel.Rows[0][4] != "10:30:00" {
		t.Fatalf("时间值应原样字符串返回: %+v", sel.Rows[0])
	}
	if sel.Rows[1][2] != nil || sel.Rows[1][3] != nil || sel.Rows[1][4] != nil {
		t.Fatalf("NULL 应为 nil: %+v", sel.Rows[1])
	}
	if len(results[4].Columns) != 1 || len(results[4].Rows) != 1 || results[4].Rows[0][0] != "_sqlrun_check" {
		t.Fatalf("SHOW TABLES 结果不符: %+v", results[4])
	}
	if results[5].Error == "" {
		t.Fatal("第六条应报错")
	}
}
