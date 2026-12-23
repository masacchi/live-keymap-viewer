/**
 * 設定のファイルを読み込む前に、変わるところを見せて確かめる欄。元に戻す手段が無く、レイヤー名は
 * 打ち直しになるので、選んだだけでは読み込まない。
 * フックを使わない(テストが関数として呼んで、ボタンのonClickを確かめる)。
 */
import type { JSX } from 'react'
import type { PortableSettingsKey } from '../../../shared/settings'
import type { SettingsChange } from '../lib/settingsFile'
import { messages } from '../messages'
import { Button } from './ui/Button'

/** 設定を足して名前を書き忘れると、ここが型検査で落ちる。 */
const NAMES: Record<PortableSettingsKey, string> = messages.settingsFile.names

export interface SettingsImportReviewProps {
  fileName: string
  changes: readonly SettingsChange[]
  /** 接続しているキーボードのUID。名前と色が、どのキーボードのものかを言い分ける。 */
  currentUid?: string | null
  onApply: () => void
  onCancel: () => void
}

export function SettingsImportReview({
  fileName,
  changes,
  currentUid,
  onApply,
  onCancel
}: SettingsImportReviewProps): JSX.Element {
  const text = messages.settingsFile
  return (
    <div className="space-y-2 rounded-md border border-line p-2">
      <p className="break-all text-2xs text-ink">
        {changes.length > 0 ? text.review(fileName) : `${fileName}: ${text.same}`}
      </p>
      {changes.length > 0 && (
        <ul className="space-y-1 text-2xs">
          {changes.map((change) => (
            <li
              key={'uid' in change ? `${change.key}:${change.uid}` : change.key}
              className="flex justify-between gap-2"
            >
              <span className="text-muted">
                {NAMES[change.key]}
                {'uid' in change && (
                  <span className="block">
                    {change.uid === currentUid
                      ? text.thisKeyboard
                      : text.otherKeyboard(change.uid.slice(-4))}
                  </span>
                )}
              </span>
              <span className="text-right text-ink tabular-nums">
                {'uid' in change ? text.layers(change.layers) : text.change(change.from, change.to)}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        {changes.length > 0 && (
          <Button size="sm" variant="primary" onClick={onApply}>
            {text.apply}
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {text.cancel}
        </Button>
      </div>
    </div>
  )
}
