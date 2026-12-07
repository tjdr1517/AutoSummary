import { confirmAction } from './confirmation'
import { useRef, useState } from 'react'
import type { SchoolChannel } from '../../shared/school'
import { Modal } from './components'
import { schoolError, type SchoolState } from './school-hooks'
import { WorkIcon } from './work-icons'
import { ParticipantProfile } from './SchoolProfiles'

export type ChannelSettingsTab = 'info' | 'members' | 'manage'

export function ChannelSettings({channel,school,initialTab,onClose,onInvite,onLeave}:{channel:SchoolChannel;school:SchoolState;initialTab:ChannelSettingsTab;onClose:()=>void;onInvite:()=>void;onLeave:()=>void}):React.JSX.Element {
  const [tab,setTab]=useState(initialTab),[name,setName]=useState(channel.name),[description,setDescription]=useState(channel.description)
  const initial = (item: SchoolChannel) => ({name:item.name, description:item.description, visibility:item.visibility, version:item.version, protected:Boolean(item.passwordProtected)})
  const [saved,setSaved]=useState(initial(channel))
  const [visibility,setVisibility]=useState(channel.visibility), [password,setPassword]=useState(''), [removePassword,setRemovePassword]=useState(false)
  const accessSettings=school.data?.capabilities?.channelAccessSettings
  const canAssign=channel.creatorId===school.data?.user.id || school.data?.user.role==='admin'
  function reset(item: SchoolChannel): void {
    setSaved(initial(item)); setName(item.name); setDescription(item.description); setVisibility(item.visibility); setPassword(''); setRemovePassword(false)
  }
  const [query,setQuery]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[status,setStatus]=useState('')
  const working=useRef(false)
  const dirty=name!==saved.name || description!==saved.description || visibility!==saved.visibility || Boolean(password) || removePassword
  const canEdit=Boolean(channel.canManage && !channel.archived)
  const members=(school.data?.users || []).filter(u=>channel.memberIds.includes(u.id))
  const matching=members.filter(u=>`${u.name} ${u.department}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  const creator=school.data?.users.find(u=>u.id===channel.creatorId)
  async function close():Promise<void> { if(working.current)return;if(dirty&&!await confirmAction({ title: '변경 내용을 버릴까요?', description: '저장하지 않은 변경 사항은 사라집니다.', confirmLabel: '버리고 닫기', cancelLabel: '계속 수정', destructive: true }))return;onClose() }
  async function change(action:'update-channel' | 'archive-channel' | 'remove-channel-member' | 'set-channel-manager',input:Record<string,unknown>,closeAfter=false):Promise<void> {
    if(working.current)return;working.current=true;setBusy(true);setError('');setStatus('')
    try {
      const result=await window.coolcalendar.school.request<SchoolChannel>(action,{channelId:channel.id,version:channel.version,...input})
      if(action==='update-channel' || !dirty) reset(result)
      setStatus('저장했습니다')
      await school.refresh()
      if(closeAfter)onClose()
    } catch(reason) {setError(schoolError(reason));await school.refresh()}
    finally {working.current=false;setBusy(false)}
  }
  return <Modal title="채널 정보" onClose={close}>
    <div className="channel-settings">
      <div className="channel-settings-heading"><WorkIcon name={channel.visibility==='school'?'hash':'lock'} size={20}/><b>{channel.name}</b>{channel.archived&&<span>보관됨</span>}</div>
      <nav className="channel-settings-tabs" aria-label="채널 설정 메뉴">{([{id:'info',label:'정보'},{id:'members',label:`참여자 ${members.length}`},...(channel.canManage?[{id:'manage',label:'관리'}]:[])] as {id:ChannelSettingsTab;label:string}[]).map(t=><button type="button" key={t.id} aria-pressed={tab===t.id} onClick={()=>{setTab(t.id);setError('');setStatus('')}}>{t.label}</button>)}</nav>
      {error&&<p className="work-alert" role="alert">{error}</p>}
      {status&&<p className="channel-settings-status" role="status">{status}</p>}
      {tab==='info'&&<form className="work-form" onSubmit={e=>{e.preventDefault();if(canEdit&&name.trim()&&dirty)void change('update-channel',{name,description,version:saved.version,...(accessSettings ? {visibility, ...(visibility==='school' && password ? {password} : removePassword ? {password:''} : {})} : {})})}}>
        {canEdit?<><label>채널 이름<input aria-label="채널 이름" maxLength={60} required value={name} disabled={busy} onChange={e=>setName(e.target.value)}/></label><label>설명<textarea aria-label="채널 설명" maxLength={500} rows={3} value={description} disabled={busy} onChange={e=>setDescription(e.target.value)}/></label></>:<div className="channel-settings-description"><span>설명</span><p>{channel.description || '등록된 설명 없음'}</p></div>}
        {canEdit && accessSettings && !channel.defaultChannel && <>
          <label>공개 범위<select value={visibility} disabled={busy} onChange={e=>{setVisibility(e.target.value as SchoolChannel['visibility']);setPassword('');setRemovePassword(false)}}><option value="school">공개 · 학교에서 찾을 수 있음</option><option value="private">비공개 · 초대로만 참여</option></select></label>
          {visibility==='school' ? <><label>참여 비밀번호<input type="password" autoComplete="new-password" minLength={10} maxLength={128} disabled={busy || removePassword} value={password} placeholder={saved.protected ? '비워 두면 현재 비밀번호 유지' : '선택 사항 · 10~128자'} onChange={e=>setPassword(e.target.value)}/></label>
          {saved.protected && <label><span><input type="checkbox" disabled={busy} checked={removePassword} onChange={e=>{setRemovePassword(e.target.checked);setPassword('')}}/> 기존 비밀번호 해제</span></label>}
          <p className="work-help">비밀번호를 설정하면 새 참여자는 비밀번호나 관리자의 초대가 있어야 대화를 볼 수 있습니다. 기존 참여자는 그대로 유지됩니다.</p></> :
          <p className="work-help">참여 중인 교직원과 초대받은 사람만 채널을 볼 수 있습니다.{saved.protected && ' 저장하면 참여 비밀번호가 해제됩니다.'}</p>}
        </>}
        <dl className="channel-settings-facts">{!(canEdit && accessSettings && !channel.defaultChannel) && <div><dt>공개 범위</dt><dd>{channel.visibility==='school'?(channel.passwordProtected?'공개 · 참여 비밀번호 필요':'공개 · 누구나 참여 가능'):'비공개 · 초대받은 교직원'}</dd></div>}<div><dt>만든 사람</dt><dd>{creator?.name || '학교 기본 채널'}</dd></div></dl>
        {canEdit&&<footer className="work-form-actions"><button type="button" className="button secondary" disabled={busy} onClick={()=>{reset(channel);setError('');setStatus('')}}>되돌리기</button><button className="button primary" disabled={busy||!school.online||!dirty||!name.trim()}>{busy?'저장 중…':'저장'}</button></footer>}
      </form>}
      {tab==='members'&&<>
        <div className="channel-settings-member-tools"><input type="search" aria-label="채널 참여자 검색" placeholder="이름·소속 검색" value={query} onChange={e=>setQuery(e.target.value)}/>{!channel.archived&&(!channel.passwordProtected||canEdit)&&<button className="button secondary small" disabled={busy||!school.online} onClick={async ()=>{if(dirty&&!await confirmAction({ title: '변경 내용을 버리고 초대할까요?', description: '저장하지 않은 채널 설정은 사라집니다.', confirmLabel: '버리고 초대', destructive: true }))return;onClose();onInvite()}}><WorkIcon name="plus" size={15}/>초대</button>}</div>
        <ul className="channel-settings-members">{matching.map(u=><li key={u.id}><ParticipantProfile user={u} isSelf={u.id===school.data?.user.id} />{u.id===channel.creatorId ? <span className="channel-owner-label">만든 사람</span> : <>
          {channel.managerIds?.includes(u.id) && <span className="channel-owner-label">담당자</span>}
          {canEdit && canAssign && accessSettings && <button type="button" className="button secondary small" disabled={busy||!school.online||dirty} onClick={()=>void change('set-channel-manager',{userId:u.id,enabled:!channel.managerIds?.includes(u.id)})}>{channel.managerIds?.includes(u.id)?'담당자 해제':'담당자 지정'}</button>}
          {canEdit&&!channel.lockLeave&&(canAssign||!channel.managerIds?.includes(u.id))&&u.id!==school.data?.user.id?<button type="button" className="button secondary small" disabled={busy||!school.online} onClick={async ()=>{if(await confirmAction({ title: '참여자를 내보낼까요?', subject: u.name, description: channel.visibility === 'school' ? '공개 채널이므로 다시 참여할 수 있습니다.' : '다시 참여하려면 초대가 필요합니다.', confirmLabel: '내보내기', destructive: true }))void change('remove-channel-member',{userId:u.id})}}>내보내기</button>:null}</>}</li>)}</ul>
        {!matching.length&&<p className="work-help">검색 결과가 없습니다.</p>}
        {channel.lockLeave && <p>모든 교직원이 참여하는 기본 채널입니다. 채널 나가기가 제한되어 있습니다.</p>}
        {channel.creatorId&&!channel.lockLeave&&<div className="channel-settings-leave"><button className="button secondary small" disabled={busy||!school.online} onClick={async ()=>{if(dirty&&!await confirmAction({ title: '변경 내용을 버릴까요?', description: '저장하지 않은 채널 설정은 사라집니다. 이어서 채널 나가기를 확인합니다.', confirmLabel: '계속', destructive: true }))return;onClose();onLeave()}}>채널 나가기</button></div>}
      </>}
      {tab==='manage'&&channel.defaultChannel && <p>보관하려면 학교 관리 센터에서 기본 채널 지정을 해제해 주세요.</p>}
      {tab==='manage'&&channel.protected && <p>보호 채널입니다. 보관하려면 학교 관리 센터에서 채널 보호를 해제해 주세요.</p>}
      {tab==='manage'&&channel.canManage&&!channel.protected&&!channel.defaultChannel&&<div className="channel-settings-archive"><h3>{channel.archived?'채널 복원':'채널 보관'}</h3><p>{channel.archived?'복원하면 다시 대화를 나눌 수 있습니다.':'목록에서 정리하고 대화와 파일은 읽기 전용으로 남깁니다.'}</p><button className="button secondary" disabled={busy||!school.online} onClick={async ()=>{if(await confirmAction({ title: channel.archived ? '채널을 복원할까요?' : '채널을 보관할까요?', subject: channel.name, description: channel.archived ? '다시 대화를 나눌 수 있습니다.' : '대화와 파일은 읽기 전용으로 유지됩니다.', confirmLabel: channel.archived ? '채널 복원' : '채널 보관' }))void change('archive-channel',{archived:!channel.archived},true)}}>{channel.archived?'채널 복원':'채널 보관'}</button></div>}
    </div>
  </Modal>
}
