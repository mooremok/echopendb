package sqlfav

import (
	"regexp"
	"strings"
)

// 库表引用的解析与导入改写。只认「子句关键词后的第一个标识符」：
// FROM / JOIN / INTO / UPDATE / TABLE（覆盖 CREATE|DROP|ALTER|TRUNCATE TABLE 与
// DELETE FROM、INSERT INTO、UPDATE），可带库名前缀（db.tbl），标识符可加
// “ ` “ / " / [] 引号。改写规则：
//   - 库名前缀：MySQL 目标替换为当前库（保留原引号风格）；SQLite 目标整个前缀删掉
//     （SQLite 无跨库限定名；裸表名本来就在工作台选中的库里执行，无需加前缀）
//   - 表名：在映射表里的替换为目标名（保留原引号风格），不在映射表里的原样保留
//
// ponytail: 关键词扫描不区分字符串/注释里的内容，注释里写 from 会被误解析（收藏确认
// 弹窗里用户可增删表名兜底）；升级路径 = 真 tokenizer。
var introRe = regexp.MustCompile(`(?i)\b(from|join|into|update|table)\b`)

// ref 一次表引用在原文中的位置；dbFrom<0 表示无限定前缀
type ref struct {
	dbFrom, dbTo   int
	tblFrom, tblTo int
	tbl            string // 去引号的表名
}

func isWordByte(c byte) bool {
	return c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9'
}

// readIdent 从 i 起跳过空白读一个标识符，返回区间（含引号）与去引号名
func readIdent(s string, i int) (from, to int, name string, ok bool) {
	i = skipWS(s, i)
	if i >= len(s) {
		return 0, 0, "", false
	}
	if c := s[i]; c == '`' || c == '"' || c == '[' {
		closing := c
		if c == '[' {
			closing = ']'
		}
		j := i + 1
		for j < len(s) && s[j] != closing {
			j++
		}
		if j >= len(s) || j == i+1 {
			return 0, 0, "", false // 未闭合或空名
		}
		return i, j + 1, s[i+1 : j], true
	}
	j := i
	for j < len(s) && (s[j] == '_' || s[j] == '$' || isWordByte(s[j])) {
		j++
	}
	if j == i {
		return 0, 0, "", false
	}
	return i, j, s[i:j], true
}

func skipWS(s string, i int) int {
	for i < len(s) && (s[i] == ' ' || s[i] == '\t' || s[i] == '\n' || s[i] == '\r') {
		i++
	}
	return i
}

// walkRefs 扫出全部库表引用。IF / NOT / EXISTS 视作 DDL 修饰词跳过
// （DROP TABLE IF EXISTS t、CREATE TABLE IF NOT EXISTS t）。
func walkRefs(sqlText string) []ref {
	var out []ref
	for _, m := range introRe.FindAllStringIndex(sqlText, -1) {
		pos := m[1]
		var dbFrom, dbTo = -1, -1
		from, to, name, ok := readIdent(sqlText, pos)
		if !ok {
			continue
		}
		for ok && isModifier(name) { // 跳过 IF / NOT / EXISTS
			from, to, name, ok = readIdent(sqlText, to)
		}
		if !ok {
			continue
		}
		if skipWS(sqlText, to) < len(sqlText) && sqlText[skipWS(sqlText, to)] == '.' {
			// 第一个标识符是库名，表名在 . 之后
			dbFrom, dbTo = from, to
			from, to, name, ok = readIdent(sqlText, skipWS(sqlText, to)+1)
			if !ok {
				continue
			}
		}
		out = append(out, ref{dbFrom: dbFrom, dbTo: dbTo, tblFrom: from, tblTo: to, tbl: name})
	}
	return out
}

func isModifier(s string) bool {
	switch strings.ToLower(s) {
	case "if", "not", "exists":
		return true
	}
	return false
}

// Refs 解析结果（收藏确认弹窗预填用）
type Refs struct {
	Dbs    []string `json:"dbs"`    // 显式限定前缀里的库名（去重、按出现顺序）
	Tables []string `json:"tables"` // 引用到的表名（去重、按出现顺序）
}

// ParseRefs 解析 SQL 里引用到的库与表
func ParseRefs(sqlText string) Refs {
	dbs := []string{}
	tables := []string{}
	seenDb := map[string]bool{}
	seenTbl := map[string]bool{}
	for _, r := range walkRefs(sqlText) {
		if r.dbFrom >= 0 {
			// 前缀区间含引号，重读一遍取去引号名
			if _, _, name, ok := readIdent(sqlText, r.dbFrom); ok && !seenDb[name] {
				seenDb[name] = true
				dbs = append(dbs, name)
			}
		}
		if !seenTbl[r.tbl] {
			seenTbl[r.tbl] = true
			tables = append(tables, r.tbl)
		}
	}
	return Refs{Dbs: dbs, Tables: tables}
}

// RewriteRefs 按当前工作台改写库表引用后返回新 SQL。
// dialect = 目标数据源方言（ddl.DialectMysql 等取值）；targetDb = 工作台当前库
// （PG 为 schema）；tableMap = 旧表名 → 新表名。
// MySQL/PG 支持限定名：前缀替换为当前库；SQLite 无跨库限定名，前缀整个删掉
func RewriteRefs(sqlText string, dialect string, targetDb string, tableMap map[string]string) string {
	if tableMap == nil {
		tableMap = map[string]string{}
	}
	var b strings.Builder
	last := 0
	for _, r := range walkRefs(sqlText) {
		// 直达表名或库前缀的起点：前缀区间交给下面的改写逻辑，不能原样复制
		segEnd := r.tblFrom
		if r.dbFrom >= 0 {
			segEnd = r.dbFrom
		}
		b.WriteString(sqlText[last:segEnd])
		if r.dbFrom >= 0 {
			switch {
			case dialect == "sqlite":
				// SQLite 目标：删掉整个前缀（连同 . 一起），表名直接顶上
			case targetDb == "":
				b.WriteString(sqlText[r.dbFrom:r.dbTo]) // 无目标库可写就保留原样
				b.WriteString(".")
			default:
				b.WriteString(quoteLike(sqlText[r.dbFrom:r.dbTo], targetDb))
				b.WriteString(".")
			}
		}
		// 表名：映射命中才替换
		if mapped, hit := tableMap[r.tbl]; hit {
			b.WriteString(quoteLike(sqlText[r.tblFrom:r.tblTo], mapped))
		} else {
			b.WriteString(sqlText[r.tblFrom:r.tblTo])
		}
		last = r.tblTo
	}
	b.WriteString(sqlText[last:])
	return b.String()
}

// quoteLike 用原文的引号风格包住新名：原文带引号就换同款引号，原文裸写就裸写
func quoteLike(orig, name string) string {
	if len(orig) >= 2 && (orig[0] == '`' || orig[0] == '"' || orig[0] == '[') {
		q := orig[0]
		if q == '[' {
			return "[" + name + "]"
		}
		return string(q) + name + string(q)
	}
	return name
}
