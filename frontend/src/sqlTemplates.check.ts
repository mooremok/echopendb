// fragPlan 自检（无框架断言脚本，不进应用包）。运行：
//   cd frontend && ./node_modules/.bin/esbuild src/sqlTemplates.check.ts --bundle --format=cjs --outfile="$TMP/sqlcheck.js" && node "$TMP/sqlcheck.js"
import {fragPlan} from './sqlTemplates'

let failed = 0
function eq(actual: unknown, expected: unknown, name: string) {
    const a = JSON.stringify(actual)
    const e = JSON.stringify(expected)
    if (a !== e) {
        failed++
        console.error(`${name}\n  actual   ${a}\n  expected ${e}`)
    }
}

// 空格后：字段 + 连接关键词，从光标处起补（fromOffset 0）
eq(fragPlan('id > 100 ', ['id', 'name'], 'mysql'), {
    fromOffset: 0,
    options: [
        {label: 'id', type: 'property'},
        {label: 'name', type: 'property'},
        ...['AND', 'OR', 'NOT', 'LIKE', 'IN', 'IS', 'NULL', 'BETWEEN', 'EXISTS'].map(label => ({label, type: 'keyword'})),
    ],
}, '空格后 = 当前表字段 + WHERE 连接关键词')

// 打词中：只补字段（关键词让给 lang-sql 自带源），替换范围收到词首
eq(fragPlan('id > 100 AND na', ['id', 'name'], 'mysql'), {
    fromOffset: 2,
    options: [{label: 'id', type: 'property'}, {label: 'name', type: 'property'}],
}, '打词中 = 只补字段，fromOffset 为词长')

// 怪列名按方言加引号 apply（MySQL 反引号 / PostgreSQL 与 SQLite 双引号）
eq(fragPlan('', ['my col'], 'mysql').options[0], {label: 'my col', type: 'property', quoted: '`my col`'}, 'MySQL 怪列名加反引号')
eq(fragPlan('', ['my col'], 'postgres').options[0], {label: 'my col', type: 'property', quoted: '"my col"'}, 'PostgreSQL 怪列名加双引号')
eq(fragPlan('', ['my col'], 'sqlite').options[0], {label: 'my col', type: 'property', quoted: '"my col"'}, 'SQLite 怪列名加双引号')

// 引号标识符结尾不算打词（ifNotIn 之外的一道保险）；$ 是合法标识符字符，不加引号
eq(fragPlan('`my col`', ['id'], 'mysql').fromOffset, 0, '引号结尾不匹配打词')
eq(fragPlan('', ['id$'], 'mysql').options[0], {label: 'id$', type: 'property'}, '含 $ 的列名按常规标识符处理')

if (failed > 0) throw new Error(`${failed} 个断言失败`)
console.log('sqlTemplates.check 全部通过')
