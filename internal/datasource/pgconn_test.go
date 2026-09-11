package datasource

import (
	"net/url"
	"testing"
)

// PG 的 DSN 是 URL：密码按 URL 规则转义，database 参数承载 schema（带 search_path，
// 值按 PG 标识符加双引号），未配置默认库时落到 postgres（实例必有，避免默认连到与
// 用户同名的库）
func TestPostgresDSN(t *testing.T) {
	ds := DataSource{Type: TypePostgres, Host: "127.0.0.1", Port: 5432, User: "u", Password: "p@ss/word"}
	if got, want := ds.DSN(), "postgres://u:p%40ss%2Fword@127.0.0.1:5432/postgres"; got != want {
		t.Fatalf("无默认库 DSN = %q, want %q", got, want)
	}
	ds.Database = "mydb"
	if got, want := ds.DSN(), "postgres://u:p%40ss%2Fword@127.0.0.1:5432/mydb"; got != want {
		t.Fatalf("带默认库 DSN = %q, want %q", got, want)
	}
	if got, want := ds.DSNWithDB("public"), "postgres://u:p%40ss%2Fword@127.0.0.1:5432/mydb?search_path=%22public%22"; got != want {
		t.Fatalf("指定 schema 的 DSN = %q, want %q", got, want)
	}
	// 特殊名 schema：按标识符加引号并翻倍内嵌引号，空格编成 %20（pgx 不认 + 为空格）
	if got, want := ds.DSNWithDB(`odd "schema"`), `postgres://u:p%40ss%2Fword@127.0.0.1:5432/mydb?search_path=%22odd%20%22%22schema%22%22%22`; got != want {
		t.Fatalf("特殊名 schema 的 DSN = %q, want %q", got, want)
	}
	if ds.DriverName() != "pgx" {
		t.Fatalf("PG 驱动名应为 pgx，got %q", ds.DriverName())
	}
}

// IPv6 主机：JoinHostPort 补方括号，裸冒号会产出不可解析的 URL
func TestPostgresDSNIPv6(t *testing.T) {
	ds := DataSource{Type: TypePostgres, Host: "::1", Port: 5432, User: "u", Password: "p"}
	got, err := url.Parse(ds.DSN())
	if err != nil {
		t.Fatalf("DSN 应为合法 URL: %v", err)
	}
	if got.Hostname() != "::1" || got.Port() != "5432" {
		t.Fatalf("IPv6 主机/端口解析不符: %q", got.Host)
	}
}

func TestPostgresValidate(t *testing.T) {
	ds := DataSource{Type: TypePostgres, Name: "n", Host: "h", Port: 5432, User: "u"}
	if err := ds.Validate(); err != nil {
		t.Fatalf("合法配置不应报错: %v", err)
	}
	// 默认库可选
	ds.Database = ""
	if err := ds.Validate(); err != nil {
		t.Fatalf("默认库可空: %v", err)
	}
	ds.Port = 0
	if err := ds.Validate(); err == nil {
		t.Fatal("端口缺失应报错")
	}
}
