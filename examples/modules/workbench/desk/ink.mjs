export function draw(canvas, drawing) {
  const ctx = canvas.getContext("2d")
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.lineWidth = 5
  ctx.lineJoin = ctx.lineCap = "round"
  ctx.strokeStyle = "#17392b"
  for (const path of drawing) {
    ctx.beginPath()
    for (const [x,y] of path) ctx.lineTo(x * canvas.width / 1000, y * canvas.height / 1000)
    ctx.stroke()
  }
}
