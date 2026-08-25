import {createContext, useContext, useEffect, useState} from 'react'
import type {ReactNode} from 'react'

export type ThemeMode = 'dark' | 'light'

// 主题状态：暗色为默认（与设计规范演示页一致），选择持久化到 localStorage。
// 切换时先挂 html.theming 让全部颜色走 200ms 过渡，260ms 后摘除（见 style.css）。
const ThemeCtx = createContext<{mode: ThemeMode, toggle: () => void}>({mode: 'dark', toggle: () => {}})

export function ThemeProvider({children}: {children: ReactNode}) {
    const [mode, setMode] = useState<ThemeMode>(() =>
        localStorage.getItem('theme') === 'light' ? 'light' : 'dark')

    useEffect(() => {
        document.documentElement.dataset.theme = mode
        localStorage.setItem('theme', mode)
    }, [mode])

    const toggle = () => {
        const root = document.documentElement
        root.classList.add('theming')
        setMode(m => (m === 'dark' ? 'light' : 'dark'))
        setTimeout(() => root.classList.remove('theming'), 260)
    }

    return <ThemeCtx.Provider value={{mode, toggle}}>{children}</ThemeCtx.Provider>
}

export const useTheme = () => useContext(ThemeCtx)
