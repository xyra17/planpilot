import jsQR from 'jsqr'

export function scanPairing(sheet, validHost) {
  const video = sheet.querySelector('video'),
    form = sheet.querySelector('form')
  const scan = sheet.querySelector('#scan'),
    file = sheet.querySelector('#ticket')
  const hint = sheet.querySelector('[role=status]')
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  let stream,
    timer,
    generation = 0
  function stop() {
    generation++
    clearTimeout(timer)
    stream?.getTracks().forEach((t) => t.stop())
    stream = null
    video.srcObject = null
    video.hidden = true
    scan.disabled = false
    scan.textContent = '扫描二维码'
    if (!sheet.isConnected) {
      observer.disconnect()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }
  const observer = new MutationObserver(() => {
    if (!sheet.isConnected) stop()
  })
  observer.observe(document.body, { childList: true })
  function onVisibility() {
    if (document.hidden) stop()
  }
  document.addEventListener('visibilitychange', onVisibility)
  function decode(source, width, height) {
    const scale = Math.min(1, 1152 / Math.max(width, height))
    canvas.width = Math.round(width * scale)
    canvas.height = Math.round(height * scale)
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height)
    const frame = ctx.getImageData(0, 0, canvas.width, canvas.height)
    const code = jsQR(frame.data, frame.width, frame.height, {
      inversionAttempts: 'dontInvert',
    })
    if (!code) return false
    let hosts, key
    const match = /^planpilot:1:([0-9.]{7,15}):([a-f0-9]{32})$/.exec(code.data)
    if (match) {
      hosts = [match[1]]
      key = match[2]
    } else {
      const v2 = /^planpilot:2:([A-Za-z0-9_-]+)$/.exec(code.data)
      if (!v2) throw Error()
      const encoded = v2[1].replace(/-/g, '+').replace(/_/g, '/')
      const raw = atob(encoded + '='.repeat((4 - encoded.length % 4) % 4))
      const payload = JSON.parse(raw)
      hosts = Array.isArray(payload.hosts) ? payload.hosts : []
      key = payload.code
    }
    if (!hosts.length || hosts.some((host) => !validHost(host)) || !/^[a-f0-9]{32}$/.test(key)) throw Error()
    stop()
    form.elements.host.value = hosts.join(',')
    form.elements.code.value = key
    hint.textContent = hosts.length > 1 ? `已识别 ${hosts.length} 个电脑地址，将自动尝试。` : '已识别，请核对电脑地址后再配对。'
    return true
  }
  function frame() {
    if (!stream || !sheet.isConnected) return stop()
    try {
      if (
        video.readyState >= 2 &&
        video.videoWidth &&
        decode(video, video.videoWidth, video.videoHeight)
      )
        return
      timer = setTimeout(frame, 220)
    } catch {
      stop()
      hint.textContent = '请扫描 PlanPilot 电脑端的配对码。'
    }
  }
  scan.onclick = async () => {
    if (stream) {
      stop()
      hint.textContent = ''
      return
    }
    const token = ++generation
    scan.disabled = true
    hint.textContent = '请将电脑上的二维码放在取景框内。'
    try {
      const capture = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      })
      if (token !== generation || !sheet.isConnected) {
        capture.getTracks().forEach((t) => t.stop())
        return
      }
      stream = capture
      video.hidden = false
      video.srcObject = stream
      await video.play()
      if (token !== generation) return
      scan.disabled = false
      scan.textContent = '停止扫描'
      frame()
    } catch {
      if (token === generation) {
        stop()
        hint.textContent = '相机不可用，可以从相册识别或手动填写。'
      }
    }
  }
  file.onchange = async () => {
    const photo = file.files[0]
    if (!photo) return
    stop()
    const url = URL.createObjectURL(photo),
      image = new Image()
    try {
      image.src = url
      await image.decode()
      if (!decode(image, image.naturalWidth, image.naturalHeight)) throw Error()
    } catch {
      hint.textContent = '没有识别到有效的 PlanPilot 配对码。'
    } finally {
      URL.revokeObjectURL(url)
      file.value = ''
    }
  }
  return stop
}
