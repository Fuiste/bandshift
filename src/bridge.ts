import { Schema as S } from 'effect'
import { ClientCommand, type Command } from './domain.ts'
import type { Control, Reply } from './contract.ts'
import type { previewBookmarks } from './import.ts'

// The browser can only name existing recordings. File selection belongs to Electron.
export const DesktopCommand = S.Union([
  ClientCommand,
  S.Struct({ op: S.Literal('import') }),
  S.Struct({ op: S.Literal('browse') }),
  S.Struct({ op: S.Literal('reveal'), id: S.NonEmptyString }),
  S.Struct({ op: S.Literal('preview'), id: S.NonEmptyString })
])
export type DesktopCommand = typeof DesktopCommand.Type
export type DesktopReply<C extends DesktopCommand> = C extends Command
  ? Reply<C>
  : C extends { op: 'import' }
    ? ReturnType<typeof previewBookmarks> | null
    : C extends { op: 'browse' }
      ? string
      : C extends { op: 'preview' }
        ? ArrayBuffer
        : void
export type DesktopEvent =
  | Control
  | { readonly type: 'disconnected'; readonly message: string }
  | { readonly type: 'audio'; readonly pcm: Uint8Array }
  | { readonly type: 'spectrum'; readonly bins: Uint8Array; readonly peak: number }
export interface Bridge {
  readonly request: <C extends DesktopCommand>(command: C) => Promise<DesktopReply<C>>
  readonly subscribe: (callback: (e: DesktopEvent) => void) => () => void
}
declare global {
  interface Window {
    readonly bandshift: Bridge
  }
}
