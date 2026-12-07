import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import pngToIco from 'png-to-ico'
import sharp from 'sharp'

const source = resolve('build/icon.png')
const destination = resolve('build/icon.ico')
const sourcePng = await readFile(source)
const sizes = [16, 24, 32, 48, 64, 128, 256]
const pngs = await Promise.all(sizes.map((size) => sharp(sourcePng).resize(size, size).png().toBuffer()))
await mkdir(dirname(destination), { recursive: true })
await writeFile(destination, await pngToIco(pngs))
// Keep the blue speech bubbles legible against both light and dark taskbars.
const trayTile = Buffer.from('<svg width="256" height="256"><rect x="8" y="8" width="240" height="240" rx="48" fill="#f4f7ff"/></svg>')
const trayMark = await sharp(sourcePng).resize(224, 224).png().toBuffer()
const trayImage = await sharp(trayTile).composite([{ input: trayMark, gravity: 'center' }]).png().toBuffer()
const traySizes = await Promise.all(sizes.map(size => sharp(trayImage).resize(size, size).png().toBuffer()))
await writeFile(resolve('build/tray.ico'), await pngToIco(traySizes))
await writeFile(resolve('../school_server/release-admin.png'), await sharp(sourcePng).resize(96, 96).png().toBuffer())
