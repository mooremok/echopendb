export type SQLKind = 'select' | 'insert' | 'update' | 'delete'

// 按方言给标识符加引号（内嵌引号翻倍转义）：MySQL 用反引号，SQLite 用双引号
export function quoteIdent(name: string, mysql: boolean): string {
    return mysql
        ? '`' + name.replaceAll('`', '``') + '`'
        : '"' + name.replaceAll('"', '""') + '"'
}

// WHERE 片段联想的候选项（纯数据，供 DataGrid 过滤框的补全源消费）
export interface FragOption {
    label: string
    type: 'property' | 'keyword'
    quoted?: string // 常规标识符缺省；怪列名给引号包裹的 apply 文本
}

export const WHERE_KWS = ['AND', 'OR', 'NOT', 'LIKE', 'IN', 'IS', 'NULL', 'BETWEEN', 'EXISTS']

// WHERE 片段补全的取词与候选逻辑（与 CodeMirror 解耦成纯函数，便于自检）：
// 光标前正在打词 → 只补当前表字段（关键词由 lang-sql 自带源负责，避免重复）；
// 空格等非词字符后 → 字段 + 连接关键词。fromOffset = 光标前要被替换的词长（无词为 0）
export function fragPlan(before: string, cols: string[], mysql: boolean): {fromOffset: number, options: FragOption[]} {
    const word = /[\w$]+$/.exec(before)
    const mk = (label: string, type: FragOption['type']): FragOption =>
        /^[A-Za-z_][\w$]*$/.test(label) ? {label, type} : {label, type, quoted: quoteIdent(label, mysql)}
    const options = cols.map(c => mk(c, 'property'))
    if (word) return {fromOffset: word[0].length, options}
    return {fromOffset: 0, options: options.concat(WHERE_KWS.map(label => ({label, type: 'keyword'})))}
}

// 右键生成的 SQL 模板。除 SELECT 外都故意不完整：涉及哪些字段、条件是什么只有用户知道，
// 占位符写清楚要填什么，让用户在编辑器里补全（也因此不依赖拉取列信息，生成即得）
export function buildSQL(kind: SQLKind, table: string, mysql: boolean): string {
    const t = quoteIdent(table, mysql)
    const q = (s: string) => quoteIdent(s, mysql)
    switch (kind) {
        case 'select':
            return `SELECT *\nFROM ${t}\nLIMIT 100;`
        case 'insert':
            return `INSERT INTO ${t} (\n  ${q('字段1')}, ${q('字段2')}\n)\nVALUES (\n  '值1', '值2'\n);`
        case 'update':
            return `UPDATE ${t}\nSET ${q('字段')} = '值'\nWHERE ${q('条件字段')} = '条件值';`
        case 'delete':
            return `DELETE FROM ${t}\nWHERE ${q('条件字段')} = '条件值';`
    }
}
