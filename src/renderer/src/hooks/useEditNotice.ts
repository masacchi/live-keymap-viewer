/** Vialでの編集を反映した知らせを、少しのあいだだけ出す(文字はToolbarとOverlayControls)。 */
import { useEffect, useState } from 'react'

/** 知らせを出しておく時間(ms)。 */
export const EDIT_NOTICE_MS = 4000

/** editedAt(反映した時刻)が変わったら、EDIT_NOTICE_MSのあいだtrueを返す。 */
export function useEditNotice(editedAt: number | null): boolean {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    // 接続し直すとnullに戻る。前の接続の知らせは残さない
    setShown(editedAt !== null)
    if (editedAt === null) return
    const timer = setTimeout(() => setShown(false), EDIT_NOTICE_MS)
    return () => clearTimeout(timer)
  }, [editedAt])
  return shown
}
