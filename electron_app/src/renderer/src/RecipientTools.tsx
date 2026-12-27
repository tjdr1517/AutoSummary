import { memo, useCallback, useMemo, useState } from 'react'
import type { MessengerContact, MessengerDirectory } from '../../shared/types'
import { recipientViews, type RecipientView } from './message-recipients'
import { WorkIcon } from './work-icons'
import './recipient-tools.css'

export type LocalRecipientTools = { save: (key: number, favorite: boolean) => void; error: string }

export function useRecipientTools(directory: MessengerDirectory, local?: LocalRecipientTools) {
  const [view, setView] = useState<RecipientView>('all')
  const [error, setError] = useState('')
  const { shortcuts } = directory
  const favorites = useMemo(() => new Set(shortcuts?.favoriteKeys), [shortcuts?.favoriteKeys])
  const scope = shortcuts?.scope
  const save = useCallback((key: number, favorite: boolean) => {
    if (!scope) return
    setError('')
    void window.coolcalendar.setRecipientFavorite(scope, key, favorite)
      .catch(() => setError('즐겨찾기를 저장하지 못했습니다. 다시 시도해 주세요.'))
  }, [scope])
  return { view: scope ? view : 'all' as const, setView, favorites, save: local?.save ?? (scope ? save : undefined), error: local?.error ?? error }
}

export function RecipientRoleSelector({ cc, onChange, toCount, ccCount, disabled }: {
  cc: boolean; onChange: (cc: boolean) => void; toCount: number; ccCount: number; disabled?: boolean
}) {
  return <div className="recipient-role" role="group" aria-label="수신 구분">
    <button type="button" disabled={disabled} aria-pressed={!cc} onClick={() => onChange(false)}>받는 사람 <b>{toCount}</b></button>
    <button type="button" disabled={disabled} aria-pressed={cc} onClick={() => onChange(true)}>참조 <b>{ccCount}</b></button>
  </div>
}

export function RecipientViews({ view, onChange, error }: {
  view: RecipientView; onChange: (view: RecipientView) => void; error: string
}) {
  return <>
    <div className="recipient-views" role="group" aria-label="교직원 목록 보기">
      {(Object.keys(recipientViews) as RecipientView[]).map(id =>
        <button key={id} type="button" data-view={id} aria-pressed={view === id}
          onClick={() => onChange(id)}>{recipientViews[id]}</button>)}
    </div>
    {error && <p className="recipient-save-error" role="alert">{error}</p>}
  </>
}

export const RecipientStar = memo(function RecipientStar({ person, favorite, save }: {
  person: MessengerContact; favorite: boolean; save: (key: number, favorite: boolean) => void
}) {
  const label = person.name + (favorite ? ' 즐겨찾기 해제' : ' 즐겨찾기 추가')
  return <button type="button" className="recipient-star" title={label} aria-label={label}
    aria-pressed={favorite} onClick={() => save(person.key, !favorite)}>
    <WorkIcon name="star" size={16}/>
  </button>
})

export function recipientEmptyText(view: RecipientView, query: string, syncing: boolean): string {
  if (syncing) return '교직원 목록을 불러오는 중…'
  if (query.trim()) return '검색 결과가 없습니다.'
  if (view === 'favorites') return '이름 옆 별표를 누르면 여기에 표시됩니다.'
  if (view === 'recent') return '최근에 쪽지를 보낸 사람이 없습니다.'
  return '등록된 교직원이 없습니다.'
}
