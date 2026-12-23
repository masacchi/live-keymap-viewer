/**
 * 図を画像にするところのうち、DOMを使うもの(計算済みの値を読む・PNGにする・クリップボードに入れる)。
 * 組み立ての規則はkeyboardImage.ts。
 */
import { imageSize, type SvgElementLike, standaloneSvg, svgDataUrl } from './keyboardImage'

/** ImageSheetの中の図を、単体のSVGにする。地の色はbodyの計算済みの背景。 */
export function svgFrom(sheet: HTMLElement): string {
  const svg = sheet.querySelector('svg')
  if (!svg) throw new Error('画像にする図が無い')
  return standaloneSvg(
    svg,
    (element: SvgElementLike) => getComputedStyle(element as unknown as Element),
    getComputedStyle(document.body).backgroundColor
  )
}

/** PNGにしてクリップボードに入れる。失敗したらreject。 */
export async function copyAsPng(svg: string): Promise<void> {
  const viewBox = /viewBox="([^"]*)"/.exec(svg)?.[1]
  if (!viewBox) throw new Error('図の大きさが分からない')
  const image = new Image()
  image.src = svgDataUrl(svg)
  await image.decode()
  const canvas = document.createElement('canvas')
  const { width, height } = imageSize(viewBox)
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('canvasが使えない')
  context.drawImage(image, 0, 0, width, height)
  const png = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('PNGにできなかった'))),
      'image/png'
    )
  )
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
}
