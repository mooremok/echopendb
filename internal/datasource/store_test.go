package datasource

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func testMySQL(id string) *DataSource {
	return &DataSource{
		ID: id, Name: "测试连接", Type: TypeMySQL,
		Host: "127.0.0.1", Port: 3306, User: "root", Password: "s3cret!",
		Database: "app", CreatedAt: time.Now(), UpdatedAt: time.Now(),
	}
}

func TestStoreRoundtrip(t *testing.T) {
	s, err := NewStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ds := testMySQL("id-1")
	if err := s.Save(ds); err != nil {
		t.Fatal(err)
	}

	list, err := s.List()
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 1 || list[0].Password != "s3cret!" || !list[0].HasPassword {
		t.Fatalf("读取结果不符: %+v", list)
	}

	got, err := s.Get("id-1")
	if err != nil {
		t.Fatal(err)
	}
	if got.User != "root" {
		t.Fatalf("Get 结果不符: %+v", got)
	}

	if _, err := s.Get("not-exist"); err == nil {
		t.Fatal("查询不存在的 ID 应返回错误")
	}
}

func TestStorePasswordNotPlaintextOnDisk(t *testing.T) {
	dir := t.TempDir()
	s, err := NewStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Save(testMySQL("id-1")); err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(filepath.Join(dir, "datasources.json"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(b), "s3cret!") {
		t.Fatal("明文密码出现在配置文件中")
	}
}

func TestStoreUpdateKeepsOldPassword(t *testing.T) {
	s, err := NewStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Save(testMySQL("id-1")); err != nil {
		t.Fatal(err)
	}
	updated := testMySQL("id-1")
	updated.Name = "改名"
	updated.Password = "" // 留空表示不改密码
	if err := s.Save(updated); err != nil {
		t.Fatal(err)
	}
	list, err := s.List()
	if err != nil {
		t.Fatal(err)
	}
	if list[0].Name != "改名" || list[0].Password != "s3cret!" {
		t.Fatalf("更新后姓名或密码不符: %+v", list[0])
	}
}

func TestStoreDelete(t *testing.T) {
	s, err := NewStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Save(testMySQL("id-1")); err != nil {
		t.Fatal(err)
	}
	if err := s.Delete("id-1"); err != nil {
		t.Fatal(err)
	}
	list, err := s.List()
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 0 {
		t.Fatalf("删除后应为空: %+v", list)
	}
	if err := s.Delete("id-1"); err == nil {
		t.Fatal("删除不存在的 ID 应返回错误")
	}
}

func TestValidate(t *testing.T) {
	cases := []struct {
		name string
		ds   DataSource
		ok   bool
	}{
		{"mysql 完整", *testMySQL("x"), true},
		{"缺名称", func() DataSource { d := testMySQL("x"); d.Name = ""; return *d }(), false},
		{"mysql 缺主机", func() DataSource { d := testMySQL("x"); d.Host = ""; return *d }(), false},
		{"mysql 端口越界", func() DataSource { d := testMySQL("x"); d.Port = 70000; return *d }(), false},
		{"sqlite 完整", DataSource{Name: "n", Type: TypeSQLite, Path: "a.db"}, true},
		{"sqlite 缺路径", DataSource{Name: "n", Type: TypeSQLite}, false},
		{"未知类型", DataSource{Name: "n", Type: "oracle"}, false},
	}
	for _, c := range cases {
		err := c.ds.Validate()
		if c.ok && err != nil {
			t.Errorf("%s: 应通过却报错 %v", c.name, err)
		}
		if !c.ok && err == nil {
			t.Errorf("%s: 应报错却通过", c.name)
		}
	}
}

func TestSQLiteConnectionCreatesFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "new.db")
	ds := DataSource{Name: "本地", Type: TypeSQLite, Path: path}
	if err := TestConnection(&ds, 10_000_000_000); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("SQLite 连接后库文件应存在: %v", err)
	}
}

// TestMySQLConnectionRemote 依赖真实远程库，环境变量缺省时跳过
func TestMySQLConnectionRemote(t *testing.T) {
	host := os.Getenv("ECHOPENDB_TEST_MYSQL_HOST")
	if host == "" {
		t.Skip("未设置 ECHOPENDB_TEST_MYSQL_HOST，跳过远程连接测试")
	}
	ds := DataSource{
		Name: "远程测试", Type: TypeMySQL,
		Host:     host,
		Port:     atoiDefault(t, os.Getenv("ECHOPENDB_TEST_MYSQL_PORT"), 3306),
		User:     os.Getenv("ECHOPENDB_TEST_MYSQL_USER"),
		Password: os.Getenv("ECHOPENDB_TEST_MYSQL_PASSWORD"),
		Database: os.Getenv("ECHOPENDB_TEST_MYSQL_DB"),
	}
	if err := TestConnection(&ds, 15_000_000_000); err != nil {
		t.Fatalf("远程连接失败: %v", err)
	}
}

func atoiDefault(t *testing.T, s string, def int) int {
	if s == "" {
		return def
	}
	n := 0
	for _, c := range s {
		if c < '0' || c > '9' {
			t.Fatalf("端口环境变量非法: %q", s)
		}
		n = n*10 + int(c-'0')
	}
	return n
}
