const test = require('node:test')
const assert = require('node:assert/strict')
const net = require('node:net')
const { encode, decode, FrameReader } = require('../src/osc')
const { fetchPatch, fetchGroups, fetchCsv, channelsFromArgs } = require('../src/eos-sync')

// Baut eine Eos-Antwort mit gemischten Typen: Strings (UID, Label, Hersteller, Modell), Ints (Index, Adresse).
function listReply(channel, index, address, label, manufacturer, model) {
  const addr = `/eos/out/get/patch/${channel}/1/list/0/21`
  const parts = [str(addr), str(',issssi'), i32(index), str('uid' + channel), str(label), str(manufacturer), str(model), i32(address)]
  return frame(Buffer.concat(parts))
}
function notesReply(channel, index, text) {
  return frame(Buffer.concat([str(`/eos/out/get/patch/${channel}/1/notes`), str(',iss'), i32(index), str('uid' + channel), str(text)]))
}
const str = (s) => { const b = Buffer.from(s); const p = Buffer.alloc(Math.ceil((b.length + 1) / 4) * 4); b.copy(p); return p }
const i32 = (n) => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b }
const frame = (p) => Buffer.concat([i32(p.length), p])

test('encode/decode roundtrip', () => {
  const [packet] = new FrameReader().push(encode('/eos/filter/add', '/eos/out/get/patch/*'))
  assert.deepEqual(decode(packet), { address: '/eos/filter/add', strings: ['/eos/out/get/patch/*'], ints: [], floats: [] })
})

test('FrameReader setzt zerstückelte Pakete zusammen', () => {
  const data = encode('/eos/ping', 'x')
  const reader = new FrameReader()
  assert.equal(reader.push(data.subarray(0, 5)).length, 0)
  assert.equal(reader.push(data.subarray(5)).length, 1)
})

test('fetchPatch liest Patch von Mock-Pult', async () => {
  const server = net.createServer((sock) => {
    const reader = new FrameReader()
    sock.on('data', (chunk) => {
      for (const raw of reader.push(chunk)) {
        const msg = decode(raw)
        if (msg.address === '/eos/get/patch/count') {
          sock.write(frame(Buffer.concat([str('/eos/out/get/patch/count'), str(',i'), i32(2)])))
        } else if (msg.address === '/eos/get/patch/index/0') {
          sock.write(listReply(101, 0, 513, 'Front', 'ETC', 'Source_Four'))
          sock.write(notesReply(101, 0, 'Gobo'))
        } else if (msg.address === '/eos/get/patch/index/1') {
          sock.write(listReply(5, 1, 1, '', '', ''))
          sock.write(notesReply(5, 1, ''))
        }
      }
    })
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const result = await fetchPatch({ host: '127.0.0.1', port: server.address().port })
  server.close()
  assert.equal(result.complete, true)
  assert.deepEqual(result.patch.map(p => p.channel), ['5', '101'])
  assert.deepEqual(result.patch[1], { channel: '101', address: '513', label: 'Front', manufacturer: 'ETC', model: 'Source_Four', fields: { gel: '', text1: '', text2: '', text3: '', text4: '', text5: '', text6: '', text7: '', text8: '', text9: '', text10: '' }, notes: 'Gobo' })
})

test('fetchPatch: großer Patch in Häppchen, verlorene Antworten werden gezielt nachgeholt', async () => {
  const COUNT = 400
  const lost = new Set([7, 120, 121, 399]) // Eos verwirft diese beim ersten Mal
  const asked = new Map()
  let open = 0
  let maxOpen = 0
  const server = net.createServer((sock) => {
    const reader = new FrameReader()
    sock.on('data', (chunk) => {
      for (const raw of reader.push(chunk)) {
        const msg = decode(raw)
        if (msg.address === '/eos/get/patch/count') {
          sock.write(frame(Buffer.concat([str('/eos/out/get/patch/count'), str(',i'), i32(COUNT)])))
          continue
        }
        const m = msg.address.match(/^\/eos\/get\/patch\/index\/(\d+)$/)
        if (!m) continue
        const i = Number(m[1])
        asked.set(i, (asked.get(i) ?? 0) + 1)
        maxOpen = Math.max(maxOpen, ++open)
        if (lost.has(i) && asked.get(i) === 1) continue
        setTimeout(() => {
          open--
          sock.write(listReply(1000 + i, i, i + 1, '', '', ''))
          sock.write(notesReply(1000 + i, i, 'n' + i))
        }, 1)
      }
    })
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const result = await fetchPatch({ host: '127.0.0.1', port: server.address().port })
  server.close()
  assert.equal(result.complete, true)
  assert.equal(result.patch.length, COUNT)
  assert.equal(result.patch[399].notes, 'n399')
  assert.ok(maxOpen <= 60, `höchstens ein Häppchen offen, waren ${maxOpen}`)
  assert.deepEqual([...asked].filter(([, n]) => n > 1).map(([i]) => i).sort((a, b) => a - b), [...lost])
})

test('fetchPatch meldet unerreichbares Pult', async () => {
  await assert.rejects(fetchPatch({ host: '127.0.0.1', port: 1 }), /fehlgeschlagen|nicht erreichbar/)
})

test('SLIP-Framing: Roundtrip und Erkennung', () => {
  const { encodeFramed, SlipReader, detectFraming } = require('../src/osc')
  const data = encodeFramed('slip', '/eos/out/user', 9)
  assert.equal(detectFraming(data), 'slip')
  const [packet] = new SlipReader().push(data)
  assert.deepEqual(decode(packet), { address: '/eos/out/user', strings: [], ints: [9], floats: [] })
})

test('channelsFromArgs löst Einzelkreise und Bereiche auf', () => {
  assert.deepEqual(channelsFromArgs([1], ['11-12']), [1, 11, 12])
  assert.deepEqual(channelsFromArgs([], ['137-139', '150']), [137, 138, 139, 150])
})

test('fetchGroups liest Gruppen von Mock-Pult', async () => {
  const groupList = (nr, label) => frame(Buffer.concat([str(`/eos/out/get/group/${nr}/list/0/3`), str(',iss'), i32(0), str('uid' + nr), str(label)]))
  const groupChannels = (nr, ints, ranges) => frame(Buffer.concat([
    str(`/eos/out/get/group/${nr}/channels/list/0/4`),
    str(',is' + 'i'.repeat(ints.length) + 's'.repeat(ranges.length)),
    i32(0), str('uid' + nr), ...ints.map(i32), ...ranges.map(str),
  ]))
  const server = net.createServer((sock) => {
    const reader = new FrameReader()
    sock.on('data', (chunk) => {
      for (const raw of reader.push(chunk)) {
        const msg = decode(raw)
        if (msg.address === '/eos/get/group/count') {
          sock.write(frame(Buffer.concat([str('/eos/out/get/group/count'), str(',i'), i32(2)])))
        } else if (msg.address === '/eos/get/group/index/0') {
          sock.write(groupList(2, 'Rücklicht'))
          sock.write(groupChannels(2, [1], ['137-139']))
        } else if (msg.address === '/eos/get/group/index/1') {
          sock.write(groupList(10, ''))
          sock.write(groupChannels(10, [], []))
        }
      }
    })
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const result = await fetchGroups({ host: '127.0.0.1', port: server.address().port })
  server.close()
  assert.equal(result.complete, true)
  assert.deepEqual(result.groups, [
    { number: '2', label: 'Rücklicht', channels: [1, 137, 138, 139] },
    { number: '10', label: '', channels: [] },
  ])
})

// /eos/out/get/csv = <offset>, <filesize>, <blob>
function csvReply(offset, size, bytes) {
  const blob = Buffer.concat([i32(bytes.length), bytes, Buffer.alloc((4 - (bytes.length % 4)) % 4)])
  return frame(Buffer.concat([str('/eos/out/get/csv'), str(',iib'), i32(offset), i32(size), blob]))
}

test('decode liest Blob-Argumente', () => {
  const [packet] = new FrameReader().push(csvReply(0, 3, Buffer.from('abc')))
  const msg = decode(packet)
  assert.deepEqual(msg.ints, [0, 3])
  assert.equal(msg.blobs[0].toString(), 'abc')
})

test('fetchCsv setzt CSV aus Stücken zusammen', async () => {
  const text = 'START_LEVELS\nTARGET_TYPE,CHANNEL,PARAMETER_TYPE_AS_TEXT,LEVEL\nCue,1,Intens,100\nSub,7,Intens,50\n'
  const bytes = Buffer.from(text)
  const cut = 21
  const server = net.createServer((sock) => {
    const reader = new FrameReader()
    sock.on('data', (chunk) => {
      for (const raw of reader.push(chunk)) {
        const address = decode(raw).address
        if (address === '/eos/subscribe') sock.write(frame(Buffer.concat([str('/eos/out/show/name'), str(',s'), str('Cinderella 2026')])))
        if (address !== '/eos/get/csv') continue
        // Reihenfolge vertauscht: zweites Stück zuerst
        sock.write(csvReply(cut, bytes.length, bytes.subarray(cut)))
        sock.write(csvReply(0, bytes.length, bytes.subarray(0, cut)))
      }
    })
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  try {
    const progress = []
    const res = await fetchCsv({ host: '127.0.0.1', port: server.address().port, onProgress: (d, t) => progress.push([d, t]) })
    assert.equal(res.size, bytes.length)
    assert.equal(res.csv.toString(), text)
    assert.equal(res.showName, 'Cinderella 2026')
    assert.deepEqual(progress.at(-1), [bytes.length, bytes.length])
  } finally {
    server.close()
  }
})

test('fetchCsv meldet Fehler, wenn das Pult keine CSV schickt', async () => {
  const server = net.createServer((sock) => { setTimeout(() => sock.end(), 50) })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  try {
    await assert.rejects(fetchCsv({ host: '127.0.0.1', port: server.address().port }), /CSV/)
  } finally {
    server.close()
  }
})
