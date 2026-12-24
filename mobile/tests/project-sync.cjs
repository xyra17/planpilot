// Intercept only the test page's pairing URL. Exercise the real browser queue
// and response handling without connecting to a workspace or saving secrets.
const assert = require('node:assert/strict')
const {
  randomBytes,
  createHash,
  createDecipheriv,
  createCipheriv,
} = require('node:crypto')
module.exports = async function verifyProjectSync(page) {
  const code = randomBytes(16).toString('hex')
  const secret = randomBytes(32).toString('hex')
  const writes = []
  const questions = []
  const failures = []
  await page.route('http://127.0.0.1:38476/exchange', async (route) => {
    try {
      const { id, box } = route.request().postDataJSON()
      const key = createHash('sha256')
        .update('planpilot-v1:' + (id === 'pair' ? code : secret))
        .digest()
      const packet = Buffer.from(box, 'base64')
      const d = createDecipheriv('aes-256-gcm', key, packet.subarray(0, 12))
      d.setAAD(Buffer.from('request:' + id))
      d.setAuthTag(packet.subarray(-16))
      const body = JSON.parse(
        Buffer.concat([
          d.update(packet.subarray(12, -16)),
          d.final(),
        ]).toString(),
      )
      let reply
      if (body.type === 'pair')
        reply = { id: 'fixture', key: secret, workspace: 'test-local' }
      else if (body.type === 'write') {
        const { item } = body.change
        writes.push(item)
        reply = {
          old: item.id,
          item: { ...item, id: 'remote-' + writes.length, version: 'v1' },
        }
      } else if (body.type === 'pilo') {
        questions.push(body.request)
        reply = {
          route: body.request.route,
          answer: '请先校对。<b>保留纯文本</b>',
        }
      } else {
        assert.equal(body.type, 'pull')
        reply = {
          items: [
            {
              kind: 'goal',
              id: 'paused',
              title: '暂停项目',
              version: 'v2',
              done: false,
            },
          ],
          removed: [],
          goalInfo: {
            paused: { status: 'paused', type: 'work' },
            'remote-1': { status: 'completed', type: 'work' },
          },
        }
      }
      const iv = randomBytes(12),
        c = createCipheriv('aes-256-gcm', key, iv)
      c.setAAD(Buffer.from('response:' + body.nonce))
      const response = Buffer.concat([
        iv,
        c.update(JSON.stringify(reply)),
        c.final(),
        c.getAuthTag(),
      ])
      await route.fulfill({
        json: { box: response.toString('base64') },
        headers: { 'access-control-allow-origin': '*' },
      })
    } catch (e) {
      failures.push(e.message)
      await route.abort()
    }
  })
  const palette = await page.locator('#palette').elementHandle()
  await page.click('#status')
  await page.fill('[name=host]', '127.0.0.1')
  await page.fill('[name=code]', code)
  await page.click('form .primary')
  await page.waitForFunction(
    () => document.querySelector('#status')?.textContent === '已同步',
  )
  assert(
    await palette.evaluate(
      (node) => node === document.querySelector('#palette'),
    ),
  )
  assert.deepEqual(failures, [])
  assert.equal(writes.length, 4)
  assert.equal(writes[0].kind, 'goal')
  assert(writes.slice(1).every((x) => x.goal === 'remote-1'))
  await page.waitForSelector('.projectInfo')
  assert.equal(await page.locator('.item.done').count(), 2)
  assert.equal(await page.locator('.note').count(), 1)
  await page.click('#pilo')
  assert.match(await page.innerText('#pickModel'), /DeepSeek Flash/)
  await page.fill('#question', '草稿')
  await page.click('#ask')
  await page.waitForSelector('.pilotReply')
  assert.deepEqual(questions[0], {
    route: 'cloud',
    question: '草稿',
    context: '',
    history: [],
  })
  assert.equal(await page.locator('.pilotReply b').count(), 0)
  await page.fill('#question', '继续')
  await page.click('#ask')
  await page.waitForFunction(
    () => document.querySelectorAll('.pilotReply').length === 2,
  )
  assert.equal(questions[1].history.length, 1)
  await page.click('#seePage')
  await page.click('#attachPage')
  await page.fill('#question', '这个项目呢？')
  await page.click('#ask')
  await page.waitForSelector('.pilotReply')
  assert.match(questions[2].context, /已验收/)
  assert(!questions[2].context.includes('暂停项目'))
  assert.equal(questions[2].history.length, 0)
  await page.click('#pickModel')
  await page.click('[data-route=local]')
  await page.fill('#question', '仅在电脑上回答')
  await page.click('#ask')
  await page.waitForSelector('.pilotReply')
  assert.deepEqual(questions[3], {
    route: 'local',
    question: '仅在电脑上回答',
    context: '',
    history: [],
  })
  await page.click('[data-keep]')
  assert.equal(
    await page.inputValue('[name=body]'),
    '请先校对。<b>保留纯文本</b>',
  )
  assert.equal(writes.length, 4)
  await page.click('.close')
  await page.waitForSelector('.sheet', { state: 'detached' })
  await page.click('#projectsBack')
  await page.click('[data-project=paused]')
  assert.equal(await page.locator('[data-add-child=task]').count(), 0)
  await page.getByText(/已暂停/).waitFor()
  await page.click('#add')
  await page.click('[data-create=task]')
  assert.equal(await page.locator('select option[value=paused]').count(), 0)
  await page.click('.close')
  const db = await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open('planpilot-pocket')
        req.onerror = () => reject(req.error)
        req.onsuccess = () => {
          const db = req.result
          const get = db.transaction('data').objectStore('data').get('state')
          get.onerror = () => reject(get.error)
          get.onsuccess = () =>
            resolve({ items: get.result.items, pending: get.result.pending })
          db.close()
        }
      }),
  )
  assert.equal(Object.keys(db.pending).length, 0)
  assert.equal(
    Object.values(db.items).filter((x) => x.goal === 'remote-1').length,
    3,
  )
  console.log(
    'PASS: simulated pairing, project ID replacement, child writes, paused projects',
  )
}
