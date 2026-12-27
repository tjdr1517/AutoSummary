// Mount the loading screen and load the font while idle. Only a claimed
// window may request the active account, recipients or draft.
const activated = new Promise<void>(resolve => {
  if (location.hash !== '#/compose-standby') return resolve()
  const off = window.coolcalendar.on('composer-activate', () => {
    off()
    history.replaceState(null, '', '#/compose')
    resolve()
  })
})

// Leave the native window responsive while the editor bundle is loading.
void import('./ComposeWindow').then(({ mount }) => mount(activated)).catch(error => {
  console.error('쪽지 편집기 불러오기 실패', error)
  document.getElementById('root')!.textContent = '편집기를 불러오지 못했습니다. 창을 닫고 다시 열어 주세요.'
})
