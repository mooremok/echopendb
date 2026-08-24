package datasource

import (
	"context"
	"database/sql"
	"fmt"
	"net/url"
	"time"
)

// errField 必填字段校验失败的统一错误格式
func errField(name string) error {
	return fmt.Errorf("%s不能为空", name)
}

func (ds *DataSource) dsn(database string) string {
	switch ds.Type {
	case TypeMySQL:
		return fmt.Sprintf("%s:%s@tcp(%s:%d)/%s?charset=utf8mb4&parseTime=true&loc=%s",
			ds.User, ds.Password, ds.Host, ds.Port, database,
			url.QueryEscape("Local"))
	default:
		// modernc.org/sqlite：文件不存在时打开即新建
		return "file:" + ds.Path
	}
}

// DSN 生成 database/sql 的驱动 DSN（带默认库）
func (ds *DataSource) DSN() string {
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
	if ds.Type == TypeMySQL {
		return "mysql"
	}
	return "sqlite"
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
