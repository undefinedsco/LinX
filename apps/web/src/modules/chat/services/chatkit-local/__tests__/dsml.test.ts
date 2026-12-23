import { expect, it } from 'vitest'
import { guardToolText, normalizeAssistantReplay } from '../tool-call-protocol'

const raw = '\n\n<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="pod_read_file">'
it('rejects leaked tool markup at every stream boundary before showing it', async () => {
  for (let i = 0; i <= raw.length; i++) {
    const visible: string[] = []
    async function* stream() {
      for (const text of [raw.slice(0, i), raw.slice(i)]) yield { text }
    }
    await expect((async () => {
      for await (const chunk of guardToolText(stream())) visible.push(chunk.text)
    })()).rejects.toThrow('工具调用')
    expect(visible.join('').trim()).toBe('')
  }
})
it('preserves ordinary text, annotations and native calls', async () => {
  const chunks = [{ text: 'a <' }, { text: ' b', annotations: [1] }, { text: '', toolCalls: [1] }]
  async function* stream() { yield* chunks }
  const result = []
  for await (const chunk of guardToolText(stream())) result.push(chunk)
  expect(result).toEqual(chunks)
})
it('marks stored assistant markup failed without changing user messages', () => {
  const item = { type: 'assistant_message', content: [{ type: 'output_text', text: raw }] }
  expect(normalizeAssistantReplay(item as never)).toMatchObject({
    status: 'failed',
    content: [],
    error: { message: expect.stringContaining('工具调用') },
  })
  expect(normalizeAssistantReplay({ ...item, type: 'user_message' } as never)).toMatchObject({ content: item.content })
})
it('flushes a literal less-than sign without duplicating a structured call', async () => {
  async function* stream() { yield { text: '<', toolCalls: [1] } }
  const result = []
  for await (const chunk of guardToolText(stream())) result.push(chunk)
  expect(result.map(chunk => chunk.text).join('')).toBe('<')
  expect(result.flatMap(chunk => chunk.toolCalls ?? [])).toEqual([1])
})

it('rejects single-pipe DSML and mid-stream tool markup emitted after opening prose', async () => {
  const variants = [
    '好的，我来帮你查看设备。\n<｜DSML｜function_calls>\n<｜DSML｜invoke name="list_devices">',
    '正在处理…<｜tool▁calls▁begin｜>list_devices',
    '先看看：<tool_call>{"name":"list_devices"}</tool_call>',
  ]
  for (const sample of variants) {
    const visible: string[] = []
    async function* stream() {
      for (let i = 0; i < sample.length; i += 4) {
        yield { text: sample.slice(i, i + 4) }
      }
    }
    await expect((async () => {
      for await (const chunk of guardToolText(stream())) visible.push(chunk.text)
    })()).rejects.toThrow('工具调用')
    expect(visible.join('')).not.toContain('DSML')
    expect(visible.join('')).not.toContain('tool_call')
    expect(visible.join('')).not.toContain('tool▁calls')
  }
})

it('preserves DSML or tool_call examples inside fenced markdown code blocks', async () => {
  const prose = '示例：\n```xml\n<｜DSML｜function_calls>\n<tool_call>ok</tool_call>\n```\n结束。'
  async function* stream() {
    for (let i = 0; i < prose.length; i += 7) {
      yield { text: prose.slice(i, i + 7) }
    }
  }
  const chunks: string[] = []
  for await (const chunk of guardToolText(stream())) chunks.push(chunk.text)
  expect(chunks.join('')).toBe(prose)
})
