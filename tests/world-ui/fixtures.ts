import type { DashboardOverview, PublicationSummary, WorldBelarusPublication, WorldTrendsOverview } from '../../src/types';
export const names=['Reuters','Associated Press',"Barron's",'BBC','Bloomberg','ANSA','EFE','Kyodo','Al Jazeera','Euronews','Wall Street Journal'];
export const publication=(id:number,source='Reuters'):PublicationSummary=>({id,documentUid:`wt-doc:${id}`,source,title:`Тестовая публикация ${id}: редакции сообщают о достигнутой договорённости`,url:`https://example.org/article/${id}`,publishedAt:'2026-11-29T08:40:00Z',category:'Мировая повестка',subcategory:null,region:'Великобритания',locality:null,eventObject:null,eventProblem:null,excerpt:'Краткое описание фактической публикации. Исходная дата сохранена.',score:3,officialResponse:null,previewImageUrl:null,hasFullText:false,seenInRuns:2});
export const sourceStats=(size=11)=>Array.from({length:size},(_,id)=>({id,name:names[id]??`Additional newsroom ${id}`,domain:`source${id}.example.org`,day:id===0?55:id===1?12:0,week:80-id,month:100-id,year:150-id,allTime:180-id}));
export const overview=(days:number,size=11):WorldTrendsOverview=>({generatedAt:'2026-11-29T09:17:00Z',sources:sourceStats(size),trends:Array.from({length:days===1?3:days===3?5:7},(_,i)=>({id:`trend-${i}`,title:['Международные переговоры завершились соглашением о прекращении огня','Ряд стран объявил совместные меры по поддержке энергоснабжения','Крупные редакции обсуждают итоги международного саммита'][i%3],summary:'Краткая сводка связывает публикации нескольких редакций об одном конкретном событии. Ссылки ниже позволяют сравнить заголовки и позиции источников.',sourceCount:3,lastSeenAt:'2026-11-29T09:17:00Z',publications:[publication(i*3+1,'Reuters'),publication(i*3+2,'BBC'),publication(i*3+3,'Associated Press')]}))});
export const dashboard={visuals:[],recent:[publication(1),publication(2,'BBC')]} as unknown as DashboardOverview;
export const belarusOverview=(days:number):WorldTrendsOverview=>{
 const view=overview(days);
 const card=(source:string,documentId:string,addsToSourceDay:boolean):WorldBelarusPublication=>({
  source,documentId,addsToSourceDay,title:`Публикация о Беларуси — ${source}`,url:`https://example.org/${source.toLowerCase()}`,
  publishedAt:'2026-11-29T08:40:00Z',observedAt:'2026-11-29T08:40:00Z',
  information:`Сообщение о Беларуси — ${source}`,reason:'Редакция сообщает о конкретном решении.',
  kind:'fact',evidence:'Belarus has changed entry rules.',textStatus:'headline_lead',
 });
 return {...view,sources:[...view.sources,{...view.sources[5],name:'PAP',id:12,domain:'infopakiety.pap.pl'}],
  belarusMedia:[card('PAP','wt-doc:pap',true),card('Reuters','wt-doc:1',false),...(days>1?[card('Kyodo','wt-doc:old',false)]:[])]};
};
