import { cpSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const source = resolve(webRoot, 'dist')
const target = resolve(webRoot, '..', '..', 'dist')

rmSync(target, { recursive: true, force: true })
cpSync(source, target, { recursive: true })
