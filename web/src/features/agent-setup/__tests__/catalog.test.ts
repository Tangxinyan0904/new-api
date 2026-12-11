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
import { describe, expect, it } from 'vitest'

import { AGENT_CLIENTS, buildClientSetup, type SetupInput } from '../catalog'

const defaults: SetupInput = {
  clientId: 'codex',
  protocol: 'openai',
  baseURL: 'https://gateway.example.test/relay/v1/',
  apiKey: '',
  model: 'team/coding-1',
  shell: 'unix',
}
const root = 'https://gateway.example.test/relay'
const key = 'sk-guide-test'
const example = (options: Partial<SetupInput>) =>
  buildClientSetup({ ...defaults, ...options })
const snippet = (options: Partial<SetupInput>, label: string) =>
  example(options).snippets.find((s) => s.label === label)?.code

describe('client guide configurations', () => {
  it('provides editable examples for every protocol offered by each client', () => {
    expect(AGENT_CLIENTS.filter((c) => c.device === 'desktop')).toHaveLength(10)
    expect(AGENT_CLIENTS.filter((c) => c.device === 'mobile')).toHaveLength(4)
    for (const c of AGENT_CLIENTS) {
      for (const protocol of c.protocols) {
        const result = example({ clientId: c.id, protocol })
        expect(result.instructions.length).toBeGreaterThan(0)
        expect(result.snippets.length).toBeGreaterThan(0)
        expect(result.snippets.map((s) => s.code).join('\n')).toContain(
          'YOUR_API_KEY'
        )
      }
    }
  })
  it.each(['unix', 'powershell', 'cmd'] as const)(
    'Codex uses a named Responses provider and a private key prompt with %s',
    (shell) => {
      const result = example({ apiKey: key, shell })
      expect(result.snippets[0].code).toContain(`base_url = "${root}/v1"`)
      expect(result.snippets[0].code).toContain('wire_api = "responses"')
      expect(result.snippets[0].code).toContain('env_key = "NEW_API_KEY"')
      expect(result.snippets[1].code).toBe(key)
      const command = result.snippets.at(-1)?.code
      expect(command).toContain('codex')
      expect(command).toContain('NEW_API_KEY')
      expect(command).not.toContain(key)
    }
  )
  it('produces native CLI configuration without a duplicate version prefix', () => {
    const config = JSON.parse(
      example({ clientId: 'claude-code', protocol: 'anthropic', apiKey: key })
        .snippets[0].code
    )
    expect(config.env).toEqual({
      ANTHROPIC_AUTH_TOKEN: key,
      ANTHROPIC_BASE_URL: root,
      ANTHROPIC_MODEL: defaults.model,
    })
    expect(
      example({ clientId: 'gemini-cli', protocol: 'gemini' }).snippets[0].code
    ).toContain(`GOOGLE_GEMINI_BASE_URL="${root}"`)
  })
  it('uses a versioned Gemini host for OpenCode/OpenClaw and their own provider configuration formats', () => {
    const openCode = JSON.parse(
      example({ clientId: 'opencode', protocol: 'gemini' }).snippets[0].code
    )
    expect(openCode.providers.site_gateway.settings.baseURL).toBe(
      `${root}/v1beta`
    )
    expect(openCode.providers.site_gateway.package).toBe(
      '@opencode/ai/providers/google'
    )
    expect(openCode.providers.site_gateway.models).toHaveProperty(
      defaults.model
    )
    const openClaw = JSON.parse(
      example({ clientId: 'openclaw', protocol: 'gemini' }).snippets[0].code
    )
    expect(openClaw.models.providers.site_gateway.baseUrl).toBe(
      `${root}/v1beta`
    )
    expect(openClaw.models.providers.site_gateway.api).toBe(
      'google-generative-ai'
    )
    expect(openClaw.agents.defaults.model.primary).toBe(
      `site_gateway/${defaults.model}`
    )
  })
  it('uses each mobile client’s URL convention and keeps proxy path prefixes', () => {
    const options = { baseURL: `${root}/v1beta/`, protocol: 'gemini' } as const
    expect(snippet({ ...options, clientId: 'chatbox' }, 'Base URL')).toBe(root)
    for (const clientId of ['kelivo', 'rikkahub', 'cherry-studio-mobile']) {
      expect(snippet({ ...options, clientId }, 'Base URL')).toBe(
        `${root}/v1beta`
      )
      expect(snippet({ clientId, protocol: 'anthropic' }, 'Base URL')).toBe(
        `${root}/v1`
      )
    }
  })
  it('keeps missing values as placeholders and rejects incompatible protocols', () => {
    expect(snippet({ clientId: 'cursor', model: '' }, 'Model ID')).toBe(
      'YOUR_MODEL_ID'
    )
    expect(example({ clientId: 'codex', protocol: 'gemini' }).snippets).toEqual(
      []
    )
  })
  it.each([
    { baseURL: 'https://user:pass@gateway.example.test' },
    { baseURL: 'http://public.example.test' },
    { baseURL: 'https://gateway.example.test#fragment' },
    { baseURL: 'https://gateway.example.test/../other' },
    {
      baseURL: `https://gateway.example.test/u${String.fromCharCode(10)}env`,
    },
    { baseURL: 'https://gateway.example.test/$HOME' },
    { baseURL: 'https://gateway.example.test/{file:secret}' },
    { apiKey: `key${String.fromCharCode(10)}ANOTHER=1` },
    { model: 'gpt" #unexpected' },
  ])('omits copyable output for unsafe inputs %o', (options) => {
    expect(example(options).snippets).toEqual([])
  })
})
