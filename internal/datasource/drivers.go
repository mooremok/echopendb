package datasource

// 驱动注册：连接测试与后续查询都依赖这些驱动
import (
	_ "github.com/go-sql-driver/mysql"
	_ "github.com/jackc/pgx/v5/stdlib"
	_ "modernc.org/sqlite"
)
