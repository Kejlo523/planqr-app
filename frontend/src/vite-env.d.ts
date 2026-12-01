/// <reference types="vite/client" />

declare const __PLANQR_BUILD__: {
  commit: string | null
  committedAt: string | null
  subject: string | null
  branch: string | null
  builtAt: string
}

interface ImportMetaEnv {
  readonly ZUT_PLAN_BASE_URL?: string
}
