import test from 'node:test'
import assert from 'node:assert/strict'
import { nextTaskAction } from '../src/shared/task-actions.ts'

const task = { creatorId:'writer',kind:'shared',status:'todo',approvalRequired:true,members:[{userId:'teacher',role:'assignee',status:'todo'},{userId:'viewer',role:'participant',status:'todo'}] }
test('목록의 빠른 처리는 책임 담당자·등록자에게만 제공한다',()=>{
  assert.equal(nextTaskAction(task,'viewer'),null)
  assert.equal(nextTaskAction(task,'outsider'),null)
  assert.equal(nextTaskAction({...task,archived:true},'writer'),null)
  assert.equal(nextTaskAction({...task,status:'done'},'writer'),null)
  assert.equal(nextTaskAction(task,'teacher').status,'doing')
})
test('담당자는 승인 업무를 직접 완료하지 않고 확인 요청까지만 진행한다',()=>{
  assert.equal(nextTaskAction({...task,status:'doing'},'teacher').status,'review')
  assert.equal(nextTaskAction({...task,status:'review'},'teacher'),null)
  assert.equal(nextTaskAction({...task,status:'review'},'writer').status,'done')
  assert.equal(nextTaskAction({...task,status:'doing',approvalRequired:false},'teacher').status,'done')
})
test('개별 제출은 작성할 담당자에게만 작성 화면을 제공한다',()=>{
  const submission={...task,kind:'submission',status:'review',members:[{userId:'teacher',role:'assignee',status:'doing'}]}
  assert.deepEqual(nextTaskAction(submission,'teacher'),{label:'제출하기',open:'compose'})
  assert.equal(nextTaskAction(submission,'writer'),null)
  assert.equal(nextTaskAction({...submission,members:[{userId:'teacher',role:'assignee',status:'done'}]},'teacher'),null)
})
test('미작성·작성 중인 제출 업무는 입력 화면을 열고 제출 확인 업무만 즉시 표시한다',()=>{
  for (const status of ['todo','doing']) {
    const submission={...task,kind:'submission',members:[{userId:'teacher',role:'assignee',status}]}
    for (const form of [{collectionColumns:[{answerField:true}]},{collectionColumns:[{type:'text'}]},{}]) {
      assert.deepEqual(nextTaskAction({...submission,...form},'teacher'),{label:'제출하기',open:'compose'})
    }
    assert.deepEqual(nextTaskAction({...submission,documentName:'제출 양식.docx'},'teacher'),{label:'문서 작성',open:'compose'})
    assert.deepEqual(nextTaskAction({...submission,submissionCheck:true},'teacher'),{label:'제출 완료',status:'done',memberId:'teacher'})
  }
})
