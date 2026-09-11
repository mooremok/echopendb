package datasource

import (
	"context"
	"database/sql"
	"fmt"
	"net"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// errField 必填字段校验失败的统一错误格式
func errField(name string) error {
	return fmt.Errorf("%s不能为空", name)
}

func (ds *DataSource) dsn(database string) string {
	switch ds.Type {
	case TypeMySQL:
		// 不开 parseTime：DATE/DATETIME/TIMESTAMP 会变成 time.Time、TIME 变成纳秒数，
		// JSON 过桥后就不复库内存储格式（数据网格显示与时间编辑器都靠原样字符串）
		return fmt.Sprintf("%s:%s@tcp(%s:%d)/%s?charset=utf8mb4",
			ds.User, ds.Password, ds.Host, ds.Port, database)
	case TypePostgres:
		// database 参数承载的是 schema 名：PG 单连接只能在一个库里，连接固定落在
		// 配置的默认库（未配置用 postgres，实例必有），schema 用 search_path 切换
		dbname := ds.Database
		if dbname == "" {
			dbname = "postgres"
		}
		u := url.URL{
			// JoinHostPort 给 IPv6 主机自动补方括号，裸冒号会让 URL 解析直接失败
			Host: net.JoinHostPort(ds.Host, strconv.Itoa(ds.Port)),
			Path: "/" + dbname,
		}
		if ds.User != "" || ds.Password != "" {
			u.User = url.UserPassword(ds.User, ds.Password)
		}
		if database != "" {
			// search_path 的值按「逗号分隔的标识符列表」解析，schema 名必须按 PG
			// 标识符加引号（内嵌引号翻倍），否则带空格/点号的 schema 连接即报
			// invalid value for parameter，多段名还会被拆成多个 schema。
			// pgx 只做百分号解码、不认 + 为空格，故空格统一编成 %20
			q := url.Values{}
			q.Set("search_path", `"`+strings.ReplaceAll(database, `"`, `""`)+`"`)
			u.RawQuery = strings.ReplaceAll(q.Encode(), "+", "%20")
		}
		u.Scheme = "postgres"
		return u.String()
	default:
		// modernc.org/sqlite：文件不存在时打开即新建
		return "file:" + ds.Path
	}
}

// DSN 生成 database/sql 的驱动 DSN（带默认库）。PG 的默认连接就是配置里那个库，
// 不需要再指定 search_path
func (ds *DataSource) DSN() string {
	if ds.Type == TypePostgres {
		return ds.dsn("")
	}
	return ds.dsn(ds.Database)
}

// DSNNoDB 不带默认库的 DSN，供元数据查询跨库浏览（SQLite 与 DSN 相同）
func (ds *DataSource) DSNNoDB() string {
	return ds.dsn("")
}

// DSNWithDB 连到指定库的 DSN，供 SQL 执行（SQLite 忽略 database）
func (ds *DataSource) DSNWithDB(database string) string {
	return ds.dsn(database)
}

// DriverName 对应驱动的 sql.Open 名称
func (ds *DataSource) DriverName() string {
	switch ds.Type {
	case TypeMySQL:
		return "mysql"
	case TypePostgres:
		return "pgx"
	default:
		return "sqlite"
	}
}

// TestConnection 真实打开连接并 Ping。SQLite 会顺带创建不存在的库文件（SQLite 的正常行为）。
func TestConnection(ds *DataSource, timeout time.Duration) error {
	if err := ds.Validate(); err != nil {
		return err
	}
	db, err := sql.Open(ds.DriverName(), ds.DSN())
	if err != nil {
		return fmt.Errorf("打开连接失败: %w", err)
	}
	defer db.Close()
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	if err := db.PingContext(ctx); err != nil {
		return fmt.Errorf("连接失败: %w", err)
	}
	return nil
}
