package datasource

import "time"

// Type 数据源类型
type Type string

const (
	TypeMySQL  Type = "mysql"
	TypeSQLite Type = "sqlite"
)

// DataSource 数据源配置。MySQL 用 Host/Port/User/Password/Database，
// SQLite 用 Path（本地库文件路径）。Password 不落盘明文（见 store.go）。
type DataSource struct {
	ID           string    `json:"id"`
	Name         string    `json:"name"`
	Type         Type      `json:"type"`
	Host         string    `json:"host"`
	Port         int       `json:"port"`
	User         string    `json:"user"`
	Password     string    `json:"password"`
	Database     string    `json:"database"`
	Path         string    `json:"path"`
	HasPassword  bool      `json:"hasPassword"`
	CreatedAt    time.Time `json:"createdAt"`
	UpdatedAt    time.Time `json:"updatedAt"`
}

// Validate 校验必填字段，返回第一个不满足的条件
func (ds *DataSource) Validate() error {
	if ds.Name == "" {
		return errField("名称")
	}
	switch ds.Type {
	case TypeMySQL:
		if ds.Host == "" {
			return errField("主机")
		}
		if ds.Port <= 0 || ds.Port > 65535 {
			return errField("端口（1-65535）")
		}
		if ds.User == "" {
			return errField("用户名")
		}
	case TypeSQLite:
		if ds.Path == "" {
			return errField("数据库文件路径")
		}
	default:
		return errField("类型（mysql 或 sqlite）")
	}
	return nil
}
