// Package sqlrun 客户端拆分多条 SQL 并逐条执行，兼容 MySQL 与 SQLite。
package sqlrun

import (
	"database/sql"
	"fmt"
	"strings"
	"time"
)

// 结果集读取上限，防止超大结果把内存和前端渲染拖垮
const (
	MaxRows    = 1000
	MaxColumns = 256
)

// StmtResult 单条语句的执行结果。查询语句填 Columns/Rows，其余填 Affected/LastInsertID；
// Error 非空表示该条失败（其前面的成功结果仍然返回）。
type StmtResult struct {
	SQL          string   `json:"sql"`
	Columns      []string `json:"columns"`
	Rows         [][]any  `json:"rows"`
	Affected     int64    `json:"affected"`
	LastInsertID int64    `json:"lastInsertId"`
	CostMS       int64    `json:"costMs"`
	Truncated    bool     `json:"truncated"`
	Error        string   `json:"error,omitempty"`
}

// Split 按分号拆分 SQL：跳过字符串/标识符引号（'…' "…" `…`）与注释
// （-- 行注释、# 行注释、/*…*/），语句原文（含注释）原样保留。
func Split(text string) []string {
	var stmts []string
	var b strings.Builder
	hasContent := false // 当前语句是否已有注释、空白以外的实质内容
	flush := func() {
		if hasContent {
			stmts = append(stmts, strings.TrimSpace(b.String()))
		}
		b.Reset()
		hasContent = false
	}
	r := []rune(text)
	n := len(r)
	for i := 0; i < n; {
		c := r[i]
		switch {
		case c == '\'' || c == '"' || c == '`':
			quote := c
			b.WriteRune(c)
			hasContent = true
			i++
			for i < n {
				d := r[i]
				b.WriteRune(d)
				// 反斜杠转义按 MySQL 语义（标识符反引号内不转义）
				if d == '\\' && quote != '`' && i+1 < n {
					b.WriteRune(r[i+1])
					i += 2
					continue
				}
				if d == quote {
					if i+1 < n && r[i+1] == quote { // 引号双写转义
						b.WriteRune(quote)
						i += 2
						continue
					}
					i++
					break
				}
				i++
			}
		case c == '-' && i+1 < n && r[i+1] == '-' && (i+2 >= n || isSpace(r[i+2])):
			// MySQL 要求 -- 后跟空白才算注释；SQLite 两种都当注释。
			// 不加这个判断会把 "SELECT 1--1" 误当注释吞掉
			for i < n && r[i] != '\n' {
				b.WriteRune(r[i])
				i++
			}
		case c == '#':
			for i < n && r[i] != '\n' {
				b.WriteRune(r[i])
				i++
			}
		case c == '/' && i+1 < n && r[i+1] == '*':
			b.WriteString("/*")
			i += 2
			for i < n {
				if r[i] == '*' && i+1 < n && r[i+1] == '/' {
					b.WriteString("*/")
					i += 2
					break
				}
				b.WriteRune(r[i])
				i++
			}
		case c == ';':
			flush()
			i++
		default:
			if !isSpace(c) {
				hasContent = true
			}
			b.WriteRune(c)
			i++
		}
	}
	flush()
	return stmts
}

func isSpace(r rune) bool {
	return r == ' ' || r == '\t' || r == '\r' || r == '\n'
}

// queryWords 这些开头词的语句期望结果集，走 Query；其余走 Exec 返回影响行数。
// ponytail: 不做"Query 失败回退 Exec"——MySQL 对以 Query 方式提交的写语句照样执行，
// 回退会导致同一条写语句执行两次；误分类只会报错，不会重复执行。
// WITH 后跟 INSERT/UPDATE 的写法会被当查询处理而报错，需要时再解析 WITH 之后的顶层动词。
var queryWords = map[string]bool{
	"select": true, "show": true, "explain": true,
	"describe": true, "desc": true, "pragma": true, "with": true,
}

func isQuery(stmt string) bool {
	s := strings.TrimLeft(stmt, " \t\r\n(")
	end := strings.IndexAny(s, " \t\r\n(")
	w := s
	if end >= 0 {
		w = s[:end]
	}
	return queryWords[strings.ToLower(w)]
}

// Run 逐条执行拆分出的语句，单条失败即停止（错误写入该条结果，前面的成功结果保留）
func Run(db *sql.DB, text string) []StmtResult {
	stmts := Split(text)
	results := make([]StmtResult, 0, len(stmts))
	for _, stmt := range stmts {
		res := StmtResult{SQL: stmt}
		start := time.Now()
		if isQuery(stmt) {
			runQuery(db, stmt, &res)
		} else {
			runExec(db, stmt, &res)
		}
		res.CostMS = time.Since(start).Milliseconds()
		results = append(results, res)
		if res.Error != "" {
			break
		}
	}
	return results
}

func runExec(db *sql.DB, stmt string, res *StmtResult) {
	r, err := db.Exec(stmt)
	if err != nil {
		res.Error = err.Error()
		return
	}
	res.Affected, _ = r.RowsAffected()
	res.LastInsertID, _ = r.LastInsertId()
}

func runQuery(db *sql.DB, stmt string, res *StmtResult) {
	rows, err := db.Query(stmt)
	if err != nil {
		res.Error = err.Error()
		return
	}
	defer rows.Close()
	cols, err := rows.Columns()
	if err != nil {
		res.Error = err.Error()
		return
	}
	if len(cols) > MaxColumns {
		res.Error = fmt.Sprintf("字段数 %d 超过上限 %d，请收窄查询列", len(cols), MaxColumns)
		return
	}
	res.Columns = cols
	for rows.Next() {
		vals := make([]any, len(cols))
		ptrs := make([]any, len(cols))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			res.Error = err.Error()
			return
		}
		for i, v := range vals {
			// []byte 会被 JSON 编成 base64，转成字符串
			if b, ok := v.([]byte); ok {
				vals[i] = string(b)
			}
		}
		res.Rows = append(res.Rows, vals)
		if len(res.Rows) >= MaxRows {
			res.Truncated = true
			break
		}
	}
	if err := rows.Err(); err != nil && res.Error == "" {
		res.Error = err.Error()
	}
}
