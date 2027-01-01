const $ = <T extends Element>(s: string) => document.querySelector<T>(s)!

const bars = (n: number, height: (i: number) => number) =>
  Array.from({ length: n }, (_, i) => `<i style="height:${height(i).toFixed(1)}%;--i:${i}"></i>`).join('')

$('.climb').innerHTML = bars(24, (i) => 8 + 92 * (i / 23))

const slider = $<HTMLInputElement>('#start')
function ramp() {
  const first = Number(slider.value)
  $('output').textContent = slider.value
  $('#d7').textContent = String(first + 6)
  $('#d30').textContent = String(first + 29)
  $('#sum').textContent = (30 * first + 435).toLocaleString()
  $('.days').innerHTML = bars(30, (i) => ((first + i) / 79) * 100)
}
slider.addEventListener('input', ramp)
ramp()
