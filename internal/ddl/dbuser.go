// 一键建库/建用户/授权表单的 SQL 生成（只生成不执行）。仅 MySQL。
package ddl

import (
	"errors"
	"fmt"
	"strings"
)

// DbUserRequest 「建库与用户」表单的生成请求。用户段留空则只建库不建用户不授权；
// CreateDb=false 表示对已有库建用户授权（不生成 CREATE DATABASE），此时用户段必填。
type DbUserRequest struct {
	CreateDb    bool     `json:"createDb"`
	Database    string   `json:"database"`
	Charset     string   `json:"charset"`
	Collation   string   `json:"collation"`
	User        string   `json:"user"`
	Host        string   `json:"host"`
	Password    string   `json:"password"`
	PrivMode    string   `json:"privMode"` // readonly | readwrite | custom
	CustomPrivs []string `json:"customPrivs"`
	Table       string   `json:"table"` // 非空 = 授权范围限定到该表，空 = 整库
}

// escStr MySQL 字符串字面量转义：默认 sql_mode 下反斜杠是转义符，先翻倍再双写单引号
func escStr(s string) string {
	return strings.ReplaceAll(strings.ReplaceAll(s, `\`, `\\`), "'", "''")
}

// charsetSafe 字符集/排序规则名按标识符裸拼进 SQL（不带引号），只放行字母数字下划线
func charsetSafe(s string) bool {
	if s == "" {
		return true
	}
	for _, r := range s {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '_') {
			return false
		}
	}
	return true
}

// BuildDbUser 生成 CREATE DATABASE / CREATE USER / GRANT（逐条分号结尾），只生成不执行
func BuildDbUser(req DbUserRequest) (string, error) {
	db := strings.TrimSpace(req.Database)
	if db == "" {
		return "", errors.New("库名不能为空")
	}
	if !charsetSafe(req.Charset) || !charsetSafe(req.Collation) {
		return "", errors.New("字符集/排序规则名称只允许字母、数字、下划线")
	}
	var stmts []string
	if req.CreateDb {
		create := "CREATE DATABASE " + quote(DialectMysql, db)
		if req.Charset != "" {
			create += " CHARACTER SET " + req.Charset
		}
		if req.Collation != "" {
			create += " COLLATE " + req.Collation
		}
		stmts = append(stmts, create+";")
	}

	user := strings.TrimSpace(req.User)
	if user == "" {
		if !req.CreateDb {
			return "", errors.New("不新建库时必须填写用户名（否则没有可执行的语句）")
		}
		return strings.Join(stmts, "\n"), nil
	}
	if req.Password == "" {
		return "", errors.New("填写了用户名时密码不能为空")
	}
	host := strings.TrimSpace(req.Host)
	if host == "" {
		host = "%"
	}
	stmts = append(stmts, fmt.Sprintf("CREATE USER '%s'@'%s' IDENTIFIED BY '%s';",
		escStr(user), escStr(host), escStr(req.Password)))

	var privs string
	switch req.PrivMode {
	case "readonly":
		privs = "SELECT"
	case "readwrite":
		privs = "SELECT, INSERT, UPDATE, DELETE"
	case "custom":
		if len(req.CustomPrivs) == 0 {
			return "", errors.New("自定义权限至少勾选一项")
		}
		privs = strings.Join(req.CustomPrivs, ", ")
	default:
		return "", fmt.Errorf("权限模板无效：%s", req.PrivMode)
	}
	on := quote(DialectMysql, db) + ".*"
	if t := strings.TrimSpace(req.Table); t != "" {
		on = quote(DialectMysql, db) + "." + quote(DialectMysql, t)
	}
	stmts = append(stmts, fmt.Sprintf("GRANT %s ON %s TO '%s'@'%s';", privs, on, escStr(user), escStr(host)))
	return strings.Join(stmts, "\n"), nil
}
