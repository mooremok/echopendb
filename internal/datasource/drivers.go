package datasource

// 驱动注册：连接测试与后续查询都依赖这两个驱动
import (
	_ "github.com/go-sql-driver/mysql"
	_ "modernc.org/sqlite"
)
