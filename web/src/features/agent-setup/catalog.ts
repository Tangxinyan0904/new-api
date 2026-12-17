/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import { normalizeApiBaseURL } from '@/hooks/use-api-request-urls'

export type GuideProtocol = 'openai' | 'anthropic' | 'gemini'
export type GuideShell = 'unix' | 'powershell' | 'cmd'

export interface ClientGuide {
  id: string
  name: string
  icon?: string
  family?: RegExp
  summary: string
  device: 'desktop' | 'mobile'
  category: 'terminal' | 'ide' | 'extension' | 'desktop' | 'mobile'
  shellSelectable?: boolean
  protocols: readonly GuideProtocol[]
  url: string
}

export const allProtocols: readonly GuideProtocol[] = [
  'openai',
  'anthropic',
  'gemini',
]
export const AGENT_CLIENTS: readonly ClientGuide[] = [
  {
    id: 'claude-code',
    family: /claude/i,
    icon: 'ClaudeCode.Color',
    summary: 'Use Claude in your terminal with a settings file.',
    name: 'Claude Code',
    device: 'desktop',
    category: 'terminal',
    protocols: ['anthropic'],
    url: 'https://code.claude.com/docs/en/llm-gateway',
  },
  {
    id: 'codex',
    family: /gpt|codex|^o[1-9]/i,
    icon: 'Codex.Color',
    summary: 'Connect Codex CLI through the Responses API.',
    name: 'Codex',
    device: 'desktop',
    category: 'terminal',
    shellSelectable: true,
    protocols: ['openai'],
    url: 'https://developers.openai.com/codex/config-reference/',
  },
  {
    id: 'gemini-cli',
    family: /gemini/i,
    icon: 'GeminiCLI.Color',
    summary: 'Set a Gemini API key and model in your .env file.',
    name: 'Gemini CLI',
    device: 'desktop',
    category: 'terminal',
    protocols: ['gemini'],
    url: 'https://geminicli.com/docs/reference/configuration/',
  },
  {
    id: 'grok-build',
    family: /grok/i,
    icon: 'Grok',
    summary: 'Set up the Grok CLI endpoint and default model.',
    name: 'Grok Build',
    device: 'desktop',
    category: 'terminal',
    shellSelectable: true,
    protocols: ['openai'],
    url: 'https://github.com/xai-org/grok-build',
  },
  {
    id: 'opencode',
    icon: 'OpenCode',
    summary: 'Add a custom provider to OpenCode.',
    name: 'OpenCode',
    device: 'desktop',
    category: 'terminal',
    shellSelectable: true,
    protocols: allProtocols,
    url: 'https://opencode.ai/docs/providers/',
  },
  {
    id: 'claude-desktop',
    family: /claude/i,
    icon: 'Claude.Color',
    summary: 'Connect the Claude desktop app via CC Switch.',
    name: 'Claude Desktop',
    device: 'desktop',
    category: 'desktop',
    protocols: ['anthropic'],
    url: 'https://github.com/farion1231/cc-switch',
  },
  {
    id: 'openclaw',
    icon: 'OpenClaw.Color',
    summary: 'Configure your gateway and the default agent model.',
    name: 'OpenClaw',
    device: 'desktop',
    category: 'terminal',
    protocols: allProtocols,
    url: 'https://docs.openclaw.ai/gateway/config-tools/custom-providers',
  },
  {
    id: 'cursor',
    icon: 'Cursor',
    summary: 'Set a custom OpenAI base URL in the editor.',
    name: 'Cursor',
    device: 'desktop',
    category: 'ide',
    protocols: ['openai'],
    url: 'https://cursor.com/docs/settings/api-keys',
  },
  {
    id: 'vscode',
    icon: 'Cline',
    summary: 'Connect the Cline extension in VS Code.',
    name: 'VS Code · Cline',
    device: 'desktop',
    category: 'extension',
    protocols: ['openai', 'anthropic'],
    url: 'https://docs.cline.bot/provider-config/openai-compatible',
  },
  {
    id: 'ccswitch-ecosystem',
    summary: 'Configure Hermes, Pi, Kimi and other apps in CC Switch.',
    name: 'CC Switch',
    device: 'desktop',
    category: 'desktop',
    protocols: allProtocols,
    url: 'https://github.com/farion1231/cc-switch',
  },
  {
    id: 'chatbox',
    summary: 'iOS · Android',
    name: 'Chatbox',
    device: 'mobile',
    category: 'mobile',
    protocols: allProtocols,
    url: 'https://chatboxai.app/',
  },
  {
    id: 'kelivo',
    summary: 'iOS · Android · HarmonyOS',
    name: 'Kelivo',
    device: 'mobile',
    category: 'mobile',
    protocols: allProtocols,
    url: 'https://github.com/Chevey339/kelivo',
  },
  {
    id: 'rikkahub',
    summary: 'Android',
    name: 'RikkaHub',
    device: 'mobile',
    category: 'mobile',
    protocols: allProtocols,
    url: 'https://github.com/rikkahub/rikkahub',
  },
  {
    id: 'cherry-studio-mobile',
    icon: 'CherryStudio.Color',
    summary: 'iOS · Android',
    name: 'Cherry Studio Mobile',
    device: 'mobile',
    category: 'mobile',
    protocols: allProtocols,
    url: 'https://github.com/CherryHQ/cherry-studio-app',
  },
]

export interface SetupInput {
  clientId: string
  protocol: GuideProtocol
  baseURL: string
  apiKey: string
  model: string
  shell: GuideShell
}

interface Snippet {
  label: string
  code: string
  field?: boolean
}
interface ClientSetup {
  instructions: string[]
  snippets: Snippet[]
}

const invalidConfig =
  'Choose a valid API address and model to generate a configuration.'
const editPrivateConfig =
  'Merge these settings into your user configuration. Keep files containing a key outside shared projects.'
const launchWithKey =
  'Run the command in a fresh terminal and paste your key at the hidden prompt.'
const selectProvider =
  'Add a provider using the selected protocol and enter the three values below.'
const restart =
  'Save the settings, start a new conversation and select this model.'

// Nothing from the user or the gateway is interpolated into these commands.
function launchCLI(
  shell: GuideShell,
  variable: string,
  command: string
): Snippet {
  if (shell === 'unix') {
    return {
      label: 'Bash / Zsh',
      code: [
        '(',
        'printf "API key: "',
        `IFS= read -rs ${variable}`,
        'printf "\\n"',
        `export ${variable}`,
        command,
        ')',
      ].join('\n'),
    }
  }
  const ps = `$env:${
    variable
  } = [Net.NetworkCredential]::new('', (Read-Host 'API key' -AsSecureString)).Password; try { ${
    command
  } } finally { Remove-Item Env:${variable} }`
  if (shell === 'cmd') {
    return {
      label: 'CMD',
      code: `powershell.exe -NoProfile -Command "${ps}"`,
    }
  }
  return { label: 'PowerShell', code: ps }
}

export function isGuideModelID(value: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]{0,255}$/.test(value)
}

export function buildClientSetup(input: SetupInput): ClientSetup {
  const client = AGENT_CLIENTS.find((item) => item.id === input.clientId)
  const root = normalizeApiBaseURL(
    input.baseURL,
    typeof window === 'undefined' ? '' : window.location.origin
  )?.replace(/\/v1beta$/, '')
  const model = input.model || 'YOUR_MODEL_ID'
  const key = input.apiKey || 'YOUR_API_KEY'
  if (
    !client ||
    !client.protocols.includes(input.protocol) ||
    !root ||
    /[\r\n\t$`{}]/.test(input.baseURL) ||
    (root.startsWith('http:') &&
      !['localhost', '127.0.0.1', '[::1]'].includes(new URL(root).hostname)) ||
    !isGuideModelID(model) ||
    !/^[a-zA-Z0-9_.-]{1,512}$/.test(key)
  ) {
    return { instructions: [invalidConfig], snippets: [] }
  }
  const v1 = `${root}/v1`
  const beta = `${root}/v1beta`
  const keyField = { label: 'API Key', code: key, field: true }
  const modelField = { label: 'Model ID', code: model, field: true }
  const versioned = input.protocol === 'gemini' ? beta : v1
  const addressFields = (url: string): Snippet[] => [
    { label: 'Base URL', code: url, field: true },
    keyField,
    modelField,
  ]
  const json = (label: string, value: unknown): Snippet => ({
    label,
    code: JSON.stringify(value, null, 2),
  })

  switch (client.id) {
    case 'claude-code':
      return {
        instructions: [
          editPrivateConfig,
          'Restart Claude Code in a terminal without an older provider override.',
        ],
        snippets: [
          json('~/.claude/settings.json', {
            env: {
              ANTHROPIC_BASE_URL: root,
              ANTHROPIC_AUTH_TOKEN: key,
              ANTHROPIC_MODEL: model,
            },
          }),
          { label: 'Terminal', code: 'claude' },
        ],
      }
    case 'codex':
      return {
        instructions: [editPrivateConfig, launchWithKey],
        snippets: [
          {
            label: '~/.codex/config.toml',
            code: [
              'model_provider = "site_gateway"',
              `model = ${JSON.stringify(model)}`,
              '',
              '[model_providers.site_gateway]',
              'name = "Site gateway"',
              `base_url = ${JSON.stringify(v1)}`,
              'wire_api = "responses"',
              'env_key = "NEW_API_KEY"',
            ].join('\n'),
          },
          keyField,
          launchCLI(input.shell, 'NEW_API_KEY', 'codex'),
        ],
      }
    case 'gemini-cli':
      return {
        instructions: [
          editPrivateConfig,
          'Choose Gemini API key authentication in Gemini CLI. The CLI adds the API version to the base URL.',
        ],
        snippets: [
          {
            label: '~/.gemini/.env',
            code: `GOOGLE_GEMINI_BASE_URL=${JSON.stringify(
              root
            )}\nGEMINI_API_KEY=${key}\nGEMINI_MODEL=${model}`,
          },
          { label: 'Terminal', code: 'gemini' },
        ],
      }
    case 'grok-build':
      return {
        instructions: [editPrivateConfig, launchWithKey],
        snippets: [
          {
            label: '~/.grok/config.toml',
            code: [
              '[endpoints]',
              `models_base_url = ${JSON.stringify(v1)}`,
              '',
              `[model.${JSON.stringify(model)}]`,
              `model = ${JSON.stringify(model)}`,
              'env_key = "XAI_API_KEY"',
              '',
              '[models]',
              `default = ${JSON.stringify(model)}`,
            ].join('\n'),
          },
          keyField,
          launchCLI(input.shell, 'XAI_API_KEY', 'grok'),
        ],
      }
    case 'opencode':
      return {
        instructions: [
          editPrivateConfig,
          'Use the custom provider format supported by your installed OpenCode release.',
          launchWithKey,
        ],
        snippets: [
          json('opencode.jsonc', {
            $schema: 'https://opencode.ai/config.json',
            model: `site_gateway/${model}`,
            providers: {
              site_gateway: {
                name: 'Site gateway',
                env: ['NEW_API_KEY'],
                package: `@opencode/ai/providers/${
                  {
                    openai: 'openai-compatible',
                    anthropic: 'anthropic',
                    gemini: 'google',
                  }[input.protocol]
                }`,
                settings: { baseURL: versioned },
                models: { [model]: { name: model } },
              },
            },
          }),
          keyField,
          launchCLI(input.shell, 'NEW_API_KEY', 'opencode'),
        ],
      }
    case 'openclaw':
      return {
        instructions: [
          editPrivateConfig,
          'Merge the provider into OpenClaw, select its model and restart the gateway.',
        ],
        snippets: [
          json('~/.openclaw/openclaw.json', {
            models: {
              mode: 'merge',
              providers: {
                site_gateway: {
                  baseUrl: input.protocol === 'anthropic' ? root : versioned,
                  api: {
                    openai: 'openai-completions',
                    anthropic: 'anthropic-messages',
                    gemini: 'google-generative-ai',
                  }[input.protocol],
                  apiKey: key,
                  models: [{ id: model, name: model }],
                },
              },
            },
            agents: {
              defaults: { model: { primary: `site_gateway/${model}` } },
            },
          }),
        ],
      }
    case 'claude-desktop':
      return {
        instructions: [
          'In CC Switch, open Claude Desktop, add an Anthropic provider and enable it. Fully quit and reopen Claude Desktop.',
          restart,
        ],
        snippets: addressFields(root),
      }
    case 'ccswitch-ecosystem':
      return {
        instructions: [
          'In CC Switch, open the target app and add a provider. Choose a protocol supported by that app and enable the profile.',
          restart,
        ],
        snippets: addressFields(input.protocol === 'openai' ? v1 : root),
      }
    case 'cursor':
      return {
        instructions: [
          'In Cursor Settings, open Models, enable the OpenAI key and override the OpenAI base URL. Custom keys apply only to supported features.',
          restart,
        ],
        snippets: addressFields(v1),
      }
    case 'vscode':
      return {
        instructions: [
          'In the Cline extension, open API settings and choose OpenAI Compatible or Anthropic with a custom base URL.',
          restart,
        ],
        snippets: addressFields(input.protocol === 'anthropic' ? root : v1),
      }
    default: {
      const bareGemini = client.id === 'chatbox' && input.protocol === 'gemini'
      const instructions = [selectProvider]
      if (bareGemini) {
        instructions.push(
          'Chatbox adds the Gemini API version automatically. Paste the address without /v1beta.'
        )
      }
      instructions.push(restart)
      return {
        instructions,
        snippets: addressFields(bareGemini ? root : versioned),
      }
    }
  }
}
