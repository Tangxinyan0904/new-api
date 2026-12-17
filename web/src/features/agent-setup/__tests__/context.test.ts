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
import { expect, it } from 'vitest'

import { guideModels } from '../guide-context'

it('keeps account and key permissions narrower than the public model catalog', () => {
  const catalog = [
    { model_name: 'gpt-public', supported_endpoint_types: ['openai-response'] },
    {
      model_name: 'gpt-usable',
      supported_endpoint_types: ['openai-response', 'openai'],
    },
    {
      model_name: 'gpt-limited',
      supported_endpoint_types: ['openai-response'],
    },
    { model_name: 'gpt-chat-only', supported_endpoint_types: ['openai'] },
  ]
  expect(
    guideModels(
      'openai',
      'codex',
      catalog,
      ['gpt-usable', 'gpt-limited', 'gpt-chat-only'],
      { model_limits_enabled: true, model_limits: 'gpt-usable,gpt-chat-only' }
    )
  ).toEqual(['gpt-usable'])
  expect(guideModels('openai', 'codex', catalog, [])).toEqual([])
  expect(guideModels('openai', 'codex', catalog, undefined)).not.toContain(
    'gpt-chat-only'
  )
})

it('uses explicit protocol metadata for aliases and skips unsafe or non-chat models', () => {
  const catalog = [
    { model_name: 'my-chat-alias', supported_endpoint_types: ['anthropic'] },
    { model_name: 'gemini-private', supported_endpoint_types: ['openai'] },
    { model_name: 'gemini-3-image', supported_endpoint_types: ['gemini'] },
    { model_name: 'bad;command', supported_endpoint_types: ['gemini'] },
  ]
  expect(guideModels('anthropic', 'claude-code', catalog, undefined)).toEqual([
    'my-chat-alias',
  ])
  expect(guideModels('gemini', 'gemini-cli', catalog, undefined)).toEqual([])
})

it('keeps Responses and chat model permissions separate for CC Switch profiles', () => {
  const catalog = [
    { model_name: 'chat-only', supported_endpoint_types: ['openai'] },
    {
      model_name: 'responses-only',
      supported_endpoint_types: ['openai-response'],
    },
  ]
  const scope = {
    model_limits_enabled: true,
    model_limits: 'chat-only,MiniMax-team,responses-only',
  }
  expect(
    guideModels(
      'openai-response',
      'ccswitch-ecosystem',
      catalog,
      ['chat-only', 'responses-only', 'MiniMax-team', 'gpt-restricted'],
      scope
    )
  ).toEqual(['responses-only'])
  expect(
    guideModels(
      'openai',
      'ccswitch-ecosystem',
      catalog,
      ['chat-only', 'responses-only', 'MiniMax-team', 'gpt-restricted'],
      scope
    )
  ).toEqual(['MiniMax-team', 'chat-only'])
})
