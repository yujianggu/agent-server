export async function* readEventData(stream) {
  const reader = stream.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  let fields = []
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += value
      let newline
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, '')
        buffer = buffer.slice(newline + 1)
        if (line.startsWith('data:')) {
          fields.push(line.slice(5).replace(/^ /, ''))
        } else if (!line && fields.length) {
          yield fields.join('\n')
          fields = []
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
