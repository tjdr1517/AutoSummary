export interface SurveyOption { id:number; order:number; kind:number; text:string }
export interface SurveyQuestion { id:number; order:number; multiple:number; minEnabled:number; min:number; maxEnabled:number; max:number; text:string; options:SurveyOption[] }
export interface SurveyAnswer { questionId:number; optionId:number; text?:string }
export interface Survey { id:number; title:string; description:string; createdAt:string; deadline:string; type:number; author:string; authorId:number; flags:number; recipientCount:number; recipientNames:string; replyCount:number; questions:SurveyQuestion[]; recipients:Array<{id:number;memberId:number;name:string;read:number}> }
export interface SurveyReply { id:number; memberId:number; name:string; date:string; answers:SurveyAnswer[] }
export interface SurveyParticipant { memberId:number; name:string }
export type SurveyParticipation = { available:true; responded:SurveyParticipant[]; pending:SurveyParticipant[] } | { available:false; reason:string }
export interface SurveyResultAnswer extends SurveyAnswer { respondent?:SurveyParticipant }
export type SurveyResponseDetails = { available:true; anonymous:boolean; answers:SurveyResultAnswer[] } | { available:false; reason:string }
export interface SurveyStatistics { id:number; total:number; replied:number; items:Array<{questionId:number;optionId:number;kind:number;count:number}>; participation?:SurveyParticipation; responses?:SurveyResponseDetails }
export interface SurveyView { survey:Survey; reply:SurveyReply|null; userId:number }
export interface SurveyDraft { requestId:string; title:string; description:string; deadline:string; anonymous:boolean; authorOnly:boolean; recipientKeys:number[]; questions:Array<{text:string; multiple:boolean; min:number; max:number; options:Array<{text:string; freeText:boolean}>}> }
export interface SurveyCreated { id:number; messageSent:boolean; warning?:string }
