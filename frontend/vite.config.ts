/// <reference types="node" />
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react-swc'
import { execFileSync } from 'child_process'
import fs from 'fs'
import path, { dirname } from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const rootEnvDir = path.resolve(__dirname, '..')

// Release metadata shown on the admin "Wersja" page. The Docker build passes the
// repository's .git as PLANQR_GIT_DIR; local builds read the checkout directly.
const readBuildInfo = () => {
  const gitDir = process.env.PLANQR_GIT_DIR || path.join(rootEnvDir, '.git')
  const git = (...args: string[]) => {
    try {
      return execFileSync('git', ['--git-dir', gitDir, '-c', 'safe.directory=*', ...args], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
      }).trim() || null
    } catch {
      return null
    }
  }
  const [commit, committedAt, subject] = (git('log', '-1', '--format=%H%x00%cI%x00%s') ?? '').split('\0')
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD')

  return {
    commit: commit || null,
    committedAt: committedAt || null,
    subject: subject || null,
    branch: branch && branch !== 'HEAD' ? branch : null,
    builtAt: new Date().toISOString(),
  }
}

const getRequiredEnv = (env: Record<string, string>, key: string) => {
  const value = env[key]

  if (!value) {
    throw new Error(`Missing required environment variable: ${key}`)
  }

  return value
}

const normalizeUrl = (value: string) => {
  if (value.startsWith('http://') || value.startsWith('https://')) {
    return value
  }

  return `http://${value}`
}

const toProxyConfig = (value: string) => {
  const url = new URL(normalizeUrl(value))

  return {
    origin: `${url.protocol}//${url.host}`,
    rewrite(requestPath: string) {
      const queryStart = requestPath.indexOf('?')
      if (queryStart === -1) return url.pathname + url.search

      const separator = url.search ? '&' : '?'
      return url.pathname + url.search + separator + requestPath.slice(queryStart + 1)
    },
  }
}

export default defineConfig(({ mode, command }) => {
  const env = loadEnv(mode, rootEnvDir, '')
  const certDir = path.resolve(rootEnvDir, env.FRONTEND_CERTS_DIR || 'certs')
  const certKeyPath = path.join(certDir, 'cert.key')
  const certPemPath = path.join(certDir, 'cert.pem')
  const hasCerts = fs.existsSync(certKeyPath) && fs.existsSync(certPemPath)

  const config = {
    envDir: rootEnvDir,
    envPrefix: ['VITE_', 'ZUT_'],
    plugins: [react()],
    define: {
      __PLANQR_BUILD__: JSON.stringify(readBuildInfo()),
    },
  }

  if (command !== 'serve') {
    return config
  }

  const frontendUrl = new URL(normalizeUrl(getRequiredEnv(env, 'FRONTEND_PUBLIC_URL')))
  const backendUrl = normalizeUrl(getRequiredEnv(env, 'BACKEND_PUBLIC_URL'))
  const studentScheduleProxy = toProxyConfig(getRequiredEnv(env, 'ZUT_SCHEDULE_STUDENT_URL'))
  const roomScheduleProxy = toProxyConfig(getRequiredEnv(env, 'ZUT_SCHEDULE_URL'))
  const frontendDevPort = Number(getRequiredEnv(env, 'FRONTEND_DEV_PORT'))

  return {
    ...config,
    server: {
      https: hasCerts ? {
        key: fs.readFileSync(certKeyPath),
        cert: fs.readFileSync(certPemPath),
      } : undefined,
      port: frontendDevPort,
      host: true,
      proxy: {
        '/status': {
          target: backendUrl,
          changeOrigin: true,
          secure: false,
        },
        '/priority-message-uploads': {
          target: backendUrl,
          changeOrigin: true,
          secure: false,
        },
        '/schedule_student.php': {
          target: studentScheduleProxy.origin,
          changeOrigin: true,
          secure: false,
          rewrite: studentScheduleProxy.rewrite,
        },
        '/schedule.php': {
          target: roomScheduleProxy.origin,
          changeOrigin: true,
          secure: false,
          rewrite: roomScheduleProxy.rewrite,
        },
        '/api': {
          target: backendUrl,
          changeOrigin: true,
          secure: false,
        },
      },
      hmr: {
        host: frontendUrl.hostname,
        protocol: frontendUrl.protocol === 'https:' ? 'wss' : 'ws',
        clientPort: frontendUrl.port ? Number(frontendUrl.port) : frontendDevPort,
      },
    },
  }
})
