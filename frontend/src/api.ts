import {
    DeleteDataSource,
    ListColumns,
    ListDataSources,
    ListDatabases,
    ListTables,
    PickSQLiteFile,
    SaveDataSource,
    TestDataSource,
} from '../wailsjs/go/main/App'
import {datasource, meta} from '../wailsjs/go/models'

export type DataSource = datasource.DataSource
export type TableInfo = meta.TableInfo
export type ColumnInfo = meta.ColumnInfo
export {datasource, meta}

// wails 桥接把 Go 错误拒绝为 Error 对象或字符串，统一取纯文本，避免「Error:」前缀
export function errMsg(e: unknown): string {
    return e instanceof Error ? e.message : String(e)
}

export const api = {
    listDataSources: ListDataSources,
    saveDataSource: SaveDataSource,
    deleteDataSource: DeleteDataSource,
    testDataSource: TestDataSource,
    pickSQLiteFile: PickSQLiteFile,
    listDatabases: ListDatabases,
    listTables: ListTables,
    listColumns: ListColumns,
}
