/**
 * 設定を書き出す・読み込む。開いたファイルと知らせの状態を持ち、設定パネルに渡す形を返す。
 * 保存できないとき(ブラウザで開いたとき)はundefined。
 */
import { useState } from 'react'
import type { SettingsImport } from '../../../shared/ipc'
import type { Settings } from '../../../shared/settings'
import type { SettingsPanelProps } from '../components/SettingsPanel'
import { dateStamp } from '../lib/keymapExport'
import { reportError } from '../lib/report'
import { fileChanges } from '../lib/settingsFile'
import { messages } from '../messages'

type Opened = Extract<SettingsImport, { kind: 'ready' }>

export function useSettingsFile(
  settings: Settings,
  uid: string | null,
  replace: (saved: Settings) => void
): SettingsPanelProps['settingsFile'] {
  const [opened, setOpened] = useState<Opened | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const api = window.api
  if (!api) return undefined

  const run = (action: () => Promise<void>): void => {
    setNotice(null)
    action().catch((error: unknown) => {
      reportError('設定のファイルを扱えなかった', String(error))
      setNotice(messages.settingsFile.failed)
    })
  }

  return {
    onExport: () =>
      run(async () => {
        const path = await api.exportSettings(
          `live-keymap-viewer-settings-${dateStamp(new Date())}`
        )
        if (path) setNotice(messages.settingsFile.saved(path))
      }),
    onOpen: () =>
      run(async () => {
        const result = await api.openSettingsFile()
        if (!result) return // ダイアログをやめた
        setOpened(result.kind === 'ready' ? result : null)
        if (result.kind === 'invalid') setNotice(messages.settingsFile.invalid[result.reason])
      }),
    notice,
    review: opened && {
      fileName: opened.fileName,
      // 描くときのいまの設定と比べる(確かめているあいだに設定を変えても、正しく出るように)
      changes: fileChanges(settings, opened.settings, opened.text),
      currentUid: uid,
      onApply: () => {
        // 返事を待つあいだに、もう一度押せないように先に閉じる
        setOpened(null)
        run(async () => {
          replace(await api.applySettingsFile(opened.text))
          setNotice(messages.settingsFile.applied)
        })
      },
      onCancel: () => setOpened(null)
    }
  }
}
