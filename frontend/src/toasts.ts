import { create } from 'zustand'

export interface Toast {
  id: number
  message: string
  type: 'error' | 'info'
  action?: {label: string; run: () => void}
}

interface ToastStore {
  toasts: Toast[]
  push: (message: string, type?: Toast['type'], action?: Toast['action']) => void
  dismiss: (id: number) => void
}

let _seq = 0
const TTL_MS = 5000, WITH_ACTION_MS = 12000

export const useToasts = create<ToastStore>((set) => ({
  toasts: [],
  push: (message, type = 'error', action) => {
    const id = ++_seq
    set((s) => ({ toasts: [...s.toasts, { id, message, type, action }] }))
    setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
    }, action ? WITH_ACTION_MS : TTL_MS)
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}))
