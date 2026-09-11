package sqlfav

import (
	"reflect"
	"testing"
)

func TestParseRefs(t *testing.T) {
	cases := []struct {
		sql    string
		dbs    []string
		tables []string
	}{
		{"SELECT * FROM users", nil, []string{"users"}},
		{"SELECT * FROM db1.users u JOIN orders o ON u.id = o.user_id", []string{"db1"}, []string{"users", "orders"}},
		{"SELECT * FROM `db1`.`user info`", []string{"db1"}, []string{"user info"}},
		{"INSERT INTO t (a, b) VALUES (1, 2)", nil, []string{"t"}},
		{"UPDATE t SET a = 1 WHERE id = 2", nil, []string{"t"}},
		{"DELETE FROM logs WHERE ts < 100", nil, []string{"logs"}},
		{"DROP TABLE IF EXISTS old_t", nil, []string{"old_t"}},
		{"CREATE TABLE IF NOT EXISTS new_t (id INT)", nil, []string{"new_t"}},
		{"SELECT * FROM (SELECT 1) x", nil, nil}, // 子查询括号打头，不误认
		{"TRUNCATE TABLE big_tbl", nil, []string{"big_tbl"}},
		{"select a.x, b.y from tbl_a a join tbl_b b on a.id = b.id", nil, []string{"tbl_a", "tbl_b"}},
	}
	for _, c := range cases {
		got := ParseRefs(c.sql)
		if c.dbs == nil {
			c.dbs = []string{}
		}
		if c.tables == nil {
			c.tables = []string{}
		}
		if !reflect.DeepEqual(got.Dbs, c.dbs) || !reflect.DeepEqual(got.Tables, c.tables) {
			t.Errorf("ParseRefs(%q) = %+v, want dbs=%v tables=%v", c.sql, got, c.dbs, c.tables)
		}
	}
}

func TestRewriteRefs(t *testing.T) {
	cases := []struct {
		name     string
		sql      string
		dialect  string
		targetDb string
		tableMap map[string]string
		want     string
	}{
		{
			"限定前缀换库+表映射",
			"SELECT * FROM olddb.users",
			"mysql", "newdb", map[string]string{"users": "members"},
			"SELECT * FROM newdb.members",
		},
		{
			"裸表名映射保留原引号",
			"SELECT * FROM `users` WHERE id = 1",
			"mysql", "newdb", map[string]string{"users": "members"},
			"SELECT * FROM `members` WHERE id = 1",
		},
		{
			"未映射的表原样保留",
			"SELECT * FROM users JOIN roles ON 1 = 1",
			"mysql", "newdb", map[string]string{"users": "members"},
			"SELECT * FROM members JOIN roles ON 1 = 1",
		},
		{
			"SQLite 目标删掉库前缀",
			"SELECT * FROM olddb.users",
			"sqlite", "", map[string]string{},
			"SELECT * FROM users",
		},
		{
			"PG 目标限定前缀换成当前 schema",
			"SELECT * FROM old_schema.users",
			"postgres", "public", nil,
			"SELECT * FROM public.users",
		},
		{
			"MySQL 目标无当前库时前缀保留",
			"SELECT * FROM olddb.users",
			"mysql", "", nil,
			"SELECT * FROM olddb.users",
		},
		{
			"多条引用分别改写",
			"UPDATE t1 SET a = 1; SELECT * FROM `t2`;",
			"sqlite", "", map[string]string{"t1": "x1", "t2": "x2"},
			"UPDATE x1 SET a = 1; SELECT * FROM `x2`;",
		},
		{
			"DROP IF EXISTS 的表也能映射",
			"DROP TABLE IF EXISTS t1",
			"sqlite", "", map[string]string{"t1": "t2"},
			"DROP TABLE IF EXISTS t2",
		},
		{
			"限定前缀带引号时新库沿用同款引号",
			"SELECT * FROM `olddb`.`users`",
			"mysql", "newdb", nil,
			"SELECT * FROM `newdb`.`users`",
		},
	}
	for _, c := range cases {
		got := RewriteRefs(c.sql, c.dialect, c.targetDb, c.tableMap)
		if got != c.want {
			t.Errorf("%s: RewriteRefs = %q, want %q", c.name, got, c.want)
		}
	}
}
