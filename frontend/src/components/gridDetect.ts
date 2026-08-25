// 单表 SELECT 识别：SQL 工作台结果页要改单元格值，前提是每行能唯一定位回源表的一行，
// 只有单表查询（无 JOIN/逗号多表/FROM 子查询/UNION）才保证这一点。识别出的表 + 表主键 +
// 结果里含全部主键列，三者齐了才开放改值；表达式/别名列按「结果列名不是真实列名」自然
// 落成只读（驱动返回的列名就是表达式文本或别名，对不上真实列）。
// ponytail: 正则识别而非语法解析——SELECT 列里的字符串字面量含 from 时会认错 FROM 位置
// （认错的表几乎必然拉不到匹配的主键，退回只读，安全但保守）。升级路径：Go 侧真解析 SQL，
// 随执行结果回传源表。
export interface SourceTable {
    db?: string // 显式库限定（otherdb.t）时的库名；缺省 = 执行时所在库
    table: string
}

// 标识符：反引号/双引号/方括号包裹（内部允许成对转义）或裸标识符。
// 注意整体带一层捕获组，拼进外层正则后：tm[1]/tm[2] 是「库限定.」的外/内层，tm[3]/tm[4]
// 是表名的外/内层，tm[5] 是表名之后的尾巴
const IDENT = '(`(?:[^`]|``)*`|"(?:[^"]|"")*"|\\[[^\\]]+\\]|[A-Za-z_$][\\w$]*)'

export function unquoteIdent(s: string): string {
    const bt = /^`((?:[^`]|``)*)`$/.exec(s)
    if (bt) return bt[1].replace(/``/g, '`')
    const dq = /^"((?:[^"]|"")*)"$/.exec(s)
    if (dq) return dq[1].replace(/""/g, '"')
    return s.replace(/^\[([^]+)\]$/, '$1')
}

// 关键字扫描前先抹掉字符串字面量：WHERE note='xxx join yyy' 不应误判成多表
function stripLiterals(s: string): string {
    return s.replace(/'[^']*'|"[^"]*"|`[^`]*`/g, '')
}

export function detectSingleTable(sql: string): SourceTable | null {
    const s = sql.trim().replace(/;+\s*$/, '')
    const m = /^select\s+[^;]+?\s+from\s+([\s\S]+)$/i.exec(s)
    if (!m) return null
    const rest = m[1].trim()
    if (rest.startsWith('(')) return null // FROM 子查询
    const tm = new RegExp(`^(${IDENT}\\.)?(${IDENT})([\\s\\S]*)$`).exec(rest)
    if (!tm) return null
    // FROM 之后的尾巴只允许 WHERE/ORDER BY/LIMIT/别名等；逗号多表、JOIN 家族、UNION 都放弃
    if (/^\s*[,;]/.test(tm[5]) || /\b(join|union|straight_join|natural)\b/i.test(stripLiterals(tm[5]))) return null
    const out: SourceTable = {table: unquoteIdent(tm[3])}
    if (tm[1]) out.db = unquoteIdent(tm[1].slice(0, -1))
    return out
}
