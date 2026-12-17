import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight, BrainCircuit, Check, CircleHelp, Compass,
  GitBranch, Link2, Network, Pencil, RotateCcw, Sparkles, Flower2, Lightbulb,
  Target, Trash2, X, ZoomIn, ZoomOut, ArrowLeft, ArrowRight, ArrowUp, ArrowDown, Eye, EyeOff
} from 'lucide-react';
import { buildMindspace, layoutMindspace, RELATIONS,
  filterMindspace, mindspaceEvidence } from './mindspaceModel';
import ReflectSelect from '../../components/ReflectSelect';
import { removeMindLink, saveMindLink, renameMindTopic, saveMindZone } from './mindspaceOperations';
import { useOwnerDeletionScope } from '../../security/OwnerDeletionContext';
import { ownerMutationOpen, runOwnerMutation } from '../../security/ownerMutationAdmission';
import { MINDSPACE_ZONES, mindZoneLabel } from './mindspaceZones';
import SmoothDisclosure from '../../components/common/SmoothDisclosure';
import ReflectContentIcon from '../../components/common/ReflectContentIcon';
import SourceReplyIdentity,{LinkedGoalReplyIdentity,LastSavedSourceIdentity} from '../../components/common/SourceReplyIdentity';
import { isArchivedRecord } from '../Archive/archiveSelectors';
import './mindspace.css';

const ICONS={session:BrainCircuit,goal:Target,proposal:Lightbulb};
const LABELS={
  session:'Тема',goal:'Цель',proposal:'Идея AI',
  active:'В работе',completed:'Выполнено',paused:'На паузе',
  saved:'Сохранено',accepted:'Принято пользователем',
  proposed:'Предложение AI',dismissed:'Отклонено',
  postponed:'Отложено'
};
const linkKey=(from,to)=>`semantic:${from.refId}:ml-${to.kind}-${to.refId}`;

function MindNode({node,selected,pendingSource,onSelect}){
  const Icon=ICONS[node.kind]||BrainCircuit;
  return (
    <button type="button" className={`reflect-mind-node reflect-mind-node--${node.kind}
      ${selected?'is-selected':''} ${pendingSource?'is-source':''}
      ${node.status==='proposed'?'is-proposed':''}
      ${node.archived?'is-archived':''}`}
      style={{left:node.x,top:node.y}} onClick={()=>onSelect(node)}
      aria-pressed={selected} aria-label={`${LABELS[node.kind]}: ${node.label}.
        ${node.archived?'Архив. ':''}${LABELS[node.status]||node.subtitle}`}>
      <span className="reflect-mind-node-orb"><Icon size={node.kind==='session'?27:22}
        strokeWidth={1.6} aria-hidden="true"/></span>
      <span className="reflect-mind-node-label">{node.label}</span>
      <span className="reflect-mind-node-metadata">
        {node.archived?'Архив · ':''}
        {node.kind==='proposal'?'Предположение AI':LABELS[node.kind]}
      </span>
    </button>
  );
}

/** Read-only rendering until a user explicitly confirms a semantic link. */
export default function Mindspace({
  sessions=[],goals=[],userId,onOpenSource,onOpenJourney,replyIdentityEnabled=false
}){
  const identityContext={sessions,userId,enabled:replyIdentityEnabled};
  const [showIdeas,setShowIdeas]=useState(true);
  const [showArchived,setShowArchived]=useState(false);
  const hasArchived=sessions.some(isArchivedRecord)||goals.some(isArchivedRecord);
  const [showGoals,setShowGoals]=useState(true);
  const [onlyUserLinks,setOnlyUserLinks]=useState(false);
  const [mapScale,setMapScale]=useState(1);
  const [selectedId,setSelectedId]=useState(null);
  const [sourceNodeId,setSourceNodeId]=useState(null);
  const [targetNodeId,setTargetNodeId]=useState(null);
  const [relation,setRelation]=useState('related');
  const [note,setNote]=useState('');
  const [editLinkId,setEditLinkId]=useState(null);
  const [confirmRemoval,setConfirmRemoval]=useState(false);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const [error,setError]=useState('');
  const [viewMode,setViewMode]=useState('constellation');
  const [editingTitle,setEditingTitle]=useState(false);
  const [titleDraft,setTitleDraft]=useState('');
  const [zoneDraft,setZoneDraft]=useState('other');
  const ownerScope=useOwnerDeletionScope();
  const binding=useMemo(()=>({userId,ownerScope}),[userId,ownerScope]);
  const activeBinding=useRef(binding);
  activeBinding.current=binding;
  const busyBinding=useRef(null);
  const current=()=>activeBinding.current===binding && ownerMutationOpen(ownerScope,userId);
  const assertCurrent=()=>{
    if(!current())throw Error('Контекст пользователя изменился. Запись не подтверждена.');
  };
  const write=(operation,args)=>runOwnerMutation(ownerScope,userId,()=>{
    assertCurrent();
    return operation(ownerScope===undefined?args:{...args,assertCurrent});
  });
  const beginWrite=()=>{
    if(busyBinding.current===binding||!current())return false;
    busyBinding.current=binding;setBusy(true);return true;
  };
  const endWrite=()=>{
    if(busyBinding.current===binding){
      busyBinding.current=null;
      if(current())setBusy(false);
    }
  };
  const canvasRef=useRef(null);
  const selectedScopeRef=useRef({userId,selectedId});
  selectedScopeRef.current={userId,selectedId};
  const graph=useMemo(()=>buildMindspace(sessions,goals,{
    includeProposals:showIdeas,includeArchived:showArchived
  }),[sessions,goals,showIdeas,showArchived]);
  // Keep the filter reversible even when candidates are currently hidden.
  const availableIdeas=useMemo(()=>buildMindspace(sessions,goals,{
    includeProposals:true,includeArchived:showArchived
  }).nodes.some(node=>node.kind==='proposal'),[sessions,goals,showArchived]);
  const displayedGraph=useMemo(()=>filterMindspace(graph,{
    showGoals,onlyUserLinks
  }),[graph,showGoals,onlyUserLinks]);
  const evidence=useMemo(()=>mindspaceEvidence(graph),[graph]);
  const layout=useMemo(()=>layoutMindspace(displayedGraph),[displayedGraph]);
  const allNodes=displayedGraph.nodes;
  const selected=allNodes.find(node=>node.id===selectedId)||null;
  useEffect(()=>{
    setZoneDraft(selected?.zone||'other');
  },[selected?.id,selected?.zone]);
  const source=allNodes.find(node=>node.id===sourceNodeId)||null;
  const target=allNodes.find(node=>node.id===targetNodeId)||null;
  const semantic=displayedGraph.edges.filter(edge=>edge.kind==='semantic');
  const connected=selected?semantic.filter(edge=>
    edge.from===selected.id||edge.to===selected.id):[];
  const sourceRecord=source?.kind==='session'?
    sessions.find(session=>session.id===source.refId):null;
  const linkDraft=source&&target?sourceRecord?.mindLinks?.find(item=>
    item.id===`ml-${target.kind}-${target.refId}`):null;
  useEffect(()=>{
    setSelectedId(null);setSourceNodeId(null);setTargetNodeId(null);
    setError('');setNotice('');setEditLinkId(null);
    setEditingTitle(false);setTitleDraft('');
    setShowArchived(false);setBusy(false);
    setRelation('related');setNote('');setConfirmRemoval(false);
    activeBinding.current=binding;busyBinding.current=null;
    return ()=>{if(activeBinding.current===binding)activeBinding.current=null;};
  },[binding]);
  useEffect(()=>{
    if(selectedId&&!allNodes.some(node=>node.id===selectedId))setSelectedId(null);
  },[allNodes,selectedId]);
  const reset=()=>{
    setSelectedId(null);setSourceNodeId(null);setTargetNodeId(null);
    setEditLinkId(null);setConfirmRemoval(false);setEditingTitle(false);
    setTitleDraft('');
    setRelation('related');setNote('');setError('');setNotice('');
  };
  const openLink=(from,to)=>{
    setSourceNodeId(from.id);setTargetNodeId(to.id);
    const prior=sessions.find(session=>session.id===from.refId)
      ?.mindLinks?.find(item=>item.id===`ml-${to.kind}-${to.refId}`);
    setRelation(Object.hasOwn(RELATIONS,prior?.relation)?prior.relation:'related');
    setNote(typeof prior?.note==='string'?prior.note:'');
    setEditLinkId(prior?.id||null);
    setConfirmRemoval(false);
    setError('');setNotice('');
  };
  const selectNode=node=>{
    if(busy)return;
    if(node.id!==selectedId) {
      setEditingTitle(false);setTitleDraft('');
    }
    if(sourceNodeId&&node.id!==sourceNodeId){
      const from=allNodes.find(value=>value.id===sourceNodeId);
      if(!from)return reset();
      if(from.archived || node.archived){
        reset();
        setError('Архивные объекты доступны только для просмотра. Восстановите их перед связыванием.');
        setSelectedId(node.id);return;
      }
      if(node.kind==='proposal'){
        setError('Идея AI не становится смысловым фактом автоматически. Обсудите её в исходном сеансе.');
        setSelectedId(node.id);return;
      }
      openLink(from,node);setSelectedId(node.id);return;
    }
    setSelectedId(node.id);
    setError('');setNotice('');
  };
  const beginLink=()=>{
    if(selected?.kind!=='session'||selected.archived)return;
    setSourceNodeId(selected.id);setTargetNodeId(null);
    setEditLinkId(null);setConfirmRemoval(false);
    setError('');setNotice('');
  };
  const onSave=async event=>{
    event.preventDefault();
    if(busy||!source||!target||!userId||source.archived||target.archived)return;
    if(!beginWrite())return;setError('');setNotice('');
    try{
      await write(saveMindLink,{userId,sourceSessionId:source.refId,
        targetKind:target.kind,targetId:target.refId,
        relation,note});
      if(!current())return;
      setNotice(editLinkId?'Связь изменена и подтверждена.':
        'Вы подтвердили смысловую связь. Она сохранена в вашей теме.');
      setSourceNodeId(null);setTargetNodeId(null);
      setEditLinkId(null);setConfirmRemoval(false);
    }catch(err){
      if(current())
        setError(err?.message||'Не удалось сохранить связь. Текст остался на экране.');
    }finally{
      endWrite();
    }
  };
  const onRemove=async()=>{
    if(!confirmRemoval||busy||!source||!target||source.archived||target.archived)return;
    if(!beginWrite())return;setError('');
    try{
      await write(removeMindLink,{userId,sourceSessionId:source.refId,
        targetKind:target.kind,targetId:target.refId});
      if(!current())return;
      reset();setNotice('Связь удалена. Исходные темы и цели остались без изменений.');
    }catch(err){
      if(current())
        setError(err?.message||'Удаление не подтверждено.');
    }finally{
      endWrite();
    }
  };
  const chooseEdge=edge=>{
    const from=allNodes.find(node=>node.id===edge.from);
    const to=allNodes.find(node=>node.id===edge.to);
    if(!from||!to)return;
    if(from.archived || to.archived){
      reset();
      setSelectedId(to.id);
      setError('Архивные связи доступны только для просмотра. Исходные данные сохранены.');
      return;
    }
    openLink(from,to);setSelectedId(to.id);
  };
  const saveTitle=async event=>{
    event.preventDefault();
    if(!userId||selected?.kind!=='session'||selected.archived||busy||!titleDraft.trim())return;
    if(!beginWrite())return;setError('');setNotice('');
    try{
      await write(renameMindTopic,{userId,sourceSessionId:selected.refId,title:titleDraft});
      if(!current())return;
      setEditingTitle(false);
      setNotice('Название на карте сохранено. Исходный сеанс не переименован.');
    }catch(err){
      if(current())
        setError(err?.message||'Не удалось изменить подпись темы.');
    }finally{
      endWrite();
    }
  };
  const center=()=>{
    const element=canvasRef.current;
    if(!element)return;
    element.scrollTo({
      left:Math.max(0,(layout.width*mapScale-element.clientWidth)/2),
      top:Math.max(0,(layout.height*mapScale-element.clientHeight)/2),
      behavior:'smooth'
    });
  };
  const noContent=!displayedGraph.nodes.length;
  const filteredEmpty=noContent && graph.nodes.length>0;
  const panMap=(x,y)=>{
    const element=canvasRef.current;
    element?.scrollBy?.({left:x,top:y,behavior:'smooth'});
  };
  const zoomMap=delta=>setMapScale(prev=>
    Math.max(.55,Math.min(1.6,Math.round((prev+delta)*100)/100)));
  const onSaveZone=async()=>{
    if(busy||!userId||selected?.kind!=='session'||selected.archived||!zoneDraft)return;
    if(!beginWrite())return;
    setError('');setNotice('');
    try{
      await write(saveMindZone,{userId,sourceSessionId:selected.refId,zoneId:zoneDraft});
      if(current() &&
          selectedScopeRef.current.selectedId===selected.id) {
        setNotice('Расположение темы подтверждено. Карта обновится из вашего сеанса.');
      }
    }catch{
      if(current() &&
          selectedScopeRef.current.selectedId===selected.id)
        setError('Не удалось подтвердить зону. Выбранный вариант сохранён в форме.');
    }finally{
      endWrite();
    }
  };
  return (
    <section className="reflect-mindspace" aria-label="Mindspace — карта смыслов">
      <header className="reflect-mindspace-top">
        <div>
          <p className="reflect-mindspace-overline"><Sparkles size={15} aria-hidden="true"/> Личное пространство</p>
          <h2 aria-label="Mindspace">Mindspace<span className="reflect-mindspace-title-dot" aria-hidden="true">.</span></h2>
          <p>Темы, решения и цели в одном пространстве.</p>
        </div>
        <div className="reflect-mindspace-stat" aria-label="Подтверждённые смысловые связи">
          <Network size={20} aria-hidden="true"/>
          <strong>{graph.confirmedLinks}</strong>
          <span>подтверждённых связей</span>
        </div>
      </header>
      <div className="reflect-mindspace-toolbar" role="group" aria-label="Вид карты">
        <div className="reflect-mindspace-segments">
          <button type="button" aria-pressed={viewMode==='constellation'}
            onClick={()=>setViewMode('constellation')}>
            <Network size={16} aria-hidden="true"/> Карта
          </button>
          <button type="button" aria-pressed={viewMode==='list'}
            onClick={()=>setViewMode('list')}>
            <Compass size={16} aria-hidden="true"/> Список
          </button>
        </div>
        <button type="button" className="reflect-mindspace-quiet"
          aria-pressed={showGoals} onClick={()=>{
            setShowGoals(value=>!value);reset();
          }}>
          <Target size={15} aria-hidden="true"/> Цели {showGoals?'видны':'скрыты'}
        </button>
        {hasArchived&&(
          <button type="button" className="reflect-mindspace-quiet"
            aria-pressed={showArchived} onClick={()=>{
              setShowArchived(value=>!value);reset();
            }}>Архив: {showArchived?'показан':'скрыт'}</button>
        )}
        {availableIdeas&&(
          <button type="button" className="reflect-mindspace-quiet"
            aria-pressed={showIdeas} onClick={()=>{
              setShowIdeas(current=>!current);reset();
            }}><Sparkles size={15} aria-hidden="true"/>
            Идеи AI {showIdeas?'видны':'скрыты'}</button>
        )}
        <button type="button" className="reflect-mindspace-quiet"
          aria-pressed={onlyUserLinks} onClick={()=>{
            setOnlyUserLinks(value=>!value);reset();
          }}>
          {onlyUserLinks?<EyeOff size={15}/>:<Eye size={15}/>}
          {onlyUserLinks?'Только связанные':'Все темы'}
        </button>
        {viewMode==='constellation'&&!noContent&&(
          <div className="reflect-mindspace-map-controls"
            role="group" aria-label="Навигация Mindspace">
            <button type="button" onClick={()=>zoomMap(-.1)}
              aria-label="Уменьшить карту"><ZoomOut size={17}/></button>
            <output aria-label="Масштаб Mindspace">{Math.round(mapScale*100)}%</output>
            <button type="button" onClick={()=>zoomMap(.1)}
              aria-label="Увеличить карту"><ZoomIn size={17}/></button>
            <button type="button" onClick={()=>panMap(-120,0)}
              aria-label="Сдвинуть карту влево"><ArrowLeft size={16}/></button>
            <button type="button" onClick={()=>panMap(120,0)}
              aria-label="Сдвинуть карту вправо"><ArrowRight size={16}/></button>
            <button type="button" onClick={()=>panMap(0,-120)}
              aria-label="Сдвинуть карту вверх"><ArrowUp size={16}/></button>
            <button type="button" onClick={()=>panMap(0,120)}
              aria-label="Сдвинуть карту вниз"><ArrowDown size={16}/></button>
            <button type="button" className="reflect-mindspace-center"
              onClick={center} aria-label="Центрировать карту">
              <RotateCcw size={17} aria-hidden="true"/>
            </button>
          </div>
        )}
      </div>
      <div className="reflect-mindspace-evidence"
        aria-label="Факты и фильтры карты мыслей">
        <p><strong>{evidence.topics}</strong> тем</p>
        <p><strong>{evidence.goals}</strong> целей пользователя</p>
        <p><strong>{evidence.aiIdeas}</strong> предложений AI</p>
        <p><strong>{evidence.confirmedLinks}</strong> подтверждённых смысловых связей</p>
      </div>
      {graph.nodes.length>0&&(
        <SmoothDisclosure label="Как устроена карта смыслов"
          iconKind="information" className="reflect-mindspace-guidance-disclosure">
          <p>Расположение тем предлагается автоматически по словам названия.
            Это не анализ личности и не доказательство смысловой связи.
            Зону можно закрепить вручную в карточке темы.</p>
          <p>Подтверждённые линии — ваши решения. Другие линии могут показывать
            только принадлежность идеи или цели исходному сеансу.
            Предлагаемые AI смысловые связи потребуют отдельного согласия
            на обработку данных, проверки и подтверждения вами.</p>
        </SmoothDisclosure>
      )}
      {source&& !target&&(
        <div className="reflect-mindspace-guidance" role="status">
          <Link2 size={17} aria-hidden="true"/>
          Выберите вторую тему или цель. Связь появится только после подтверждения.
          <button type="button" onClick={reset} aria-label="Отменить связывание"><X size={16}/></button>
        </div>
      )}
      {noContent?(
        <div className="reflect-mindspace-empty" role="status">
          <div className="reflect-mindspace-empty-art">
            <span><BrainCircuit size={31}/></span>
            <span><Link2 size={23}/></span>
            <span><Target size={29}/></span>
          </div>
          <h3>{filteredEmpty?'Под эти фильтры нет подтверждённых связей':
              'Смыслы появятся из ваших записей'}</h3>
          <p>{filteredEmpty
            ? 'Снимите фильтр «Только связанные» или покажите скрытые типы узлов.'
            : hasArchived && !showArchived
              ? 'Все сохранённые темы и цели находятся в архиве. Можно посмотреть их в режиме истории.'
              : 'Сохраните первую тему или цель. Мы не создаём психологический профиль и не придумываем связи без ваших решений.'}</p>
          {!showArchived&&hasArchived&&graph.nodes.length===0&&
            <button type="button" onClick={()=>setShowArchived(true)}>Показать архив</button>}
          {filteredEmpty&&<button type="button" onClick={()=>{
            setOnlyUserLinks(false);setShowGoals(true);setShowIdeas(true);
          }}>Показать все узлы</button>}
        </div>
      ):(
        <>
          {viewMode==='constellation'?(
            <div className="reflect-mindspace-viewport" ref={canvasRef}
              role="region" tabIndex={0}
              aria-label="Прокручиваемое смысловое пространство">
              <div className="reflect-mindspace-zoom-spacer"
                style={{width:layout.width*mapScale,height:layout.height*mapScale}}>
              <div className="reflect-mindspace-world"
                style={{width:layout.width,height:layout.height,
                  transform:`scale(${mapScale})`,transformOrigin:'top left'}}>
                <svg className="reflect-mindspace-svg" aria-hidden="true"
                  width={layout.width} height={layout.height}>
                  <defs>
                    <radialGradient id="reflect-mind-aura">
                      <stop offset="0" stopColor="var(--reflect-accent)" stopOpacity=".10"/>
                      <stop offset="1" stopColor="var(--reflect-accent)" stopOpacity="0"/>
                    </radialGradient>
                  </defs>
                  <circle cx={layout.width/2} cy={layout.height/2} r="270"
                    fill="url(#reflect-mind-aura)"/>
                  <circle cx={layout.width/2} cy={layout.height/2} r="332"
                    className="reflect-mindspace-orbit"/>
                  <circle cx={layout.width/2} cy={layout.height/2} r="194"
                    className="reflect-mindspace-orbit"/>
                  <circle cx={layout.width/2} cy={layout.height/2} r="92"
                    className="reflect-mindspace-orbit reflect-mindspace-orbit--inner"/>
                  {MINDSPACE_ZONES.filter(zone=>zone.id!=='other').map(zone=>(
                    <line key={zone.id} x1={layout.width/2} y1={layout.height/2}
                      x2={zone.x*layout.width} y2={zone.y*layout.height}
                      className="reflect-mindspace-axis"/>
                  ))}
                  {layout.edges.map(edge=>(
                    <line key={edge.id} x1={edge.x1} y1={edge.y1}
                      x2={edge.x2} y2={edge.y2}
                      className={`reflect-mind-edge reflect-mind-edge--${edge.kind}
                        reflect-mind-edge--${edge.relation}`}/>
                  ))}
                </svg>
                {MINDSPACE_ZONES.map(zone=>(
                  <span className={`reflect-mindspace-zone reflect-mindspace-zone--${zone.id}`}
                    key={zone.id} aria-hidden="true"
                    style={{
                      left:zone.x*layout.width,
                      top:zone.y*layout.height +
                        (zone.id==='other'?100:zone.y<.18?28:zone.y>.83?-28:0)
                    }}>
                    <ReflectContentIcon kind={zone.icon} size={17}/>
                    <span>{zone.label}</span>
                  </span>
                ))}
                <span className="reflect-mindspace-centerlabel" aria-hidden="true">
                  <Flower2 size={25} strokeWidth={1.25}/>
                  здесь и сейчас
                </span>
                {layout.nodes.map(node=>(
                  <MindNode key={node.id} node={node}
                    selected={selectedId===node.id}
                    pendingSource={sourceNodeId===node.id}
                    onSelect={selectNode}/>
                ))}
              </div>
              </div>
            </div>
          ):(
            <div className="reflect-mindspace-accessible-list"
              role="region" aria-label="Список тем, целей и AI-идей">
              {displayedGraph.nodes.map(node=>{
                const Icon=ICONS[node.kind]||CircleHelp;
                return <button type="button" key={node.id}
                  onClick={()=>selectNode(node)} aria-pressed={selectedId===node.id}
                  aria-label={`${LABELS[node.kind]}: ${node.label}.
                    ${LABELS[node.status]||node.subtitle}`}>
                  <Icon size={20} aria-hidden="true"/>
                  <span><strong>{node.label}</strong>
                    <small>{node.archived?'Архив · ':''}{LABELS[node.kind]} · {LABELS[node.status]||node.subtitle}</small>
                  </span><ArrowUpRight size={16} aria-hidden="true"/>
                </button>;
              })}
            </div>
          )}
          <div className="reflect-mindspace-bottom">
            <p className="reflect-mindspace-legend">
              <span className="reflect-mindspace-dot reflect-mindspace-dot--session"/> Тема
              <span className="reflect-mindspace-dot reflect-mindspace-dot--goal"/> Цель
              <span className="reflect-mindspace-dot reflect-mindspace-dot--proposal"/> Идея AI
              <span className="reflect-mindspace-legend-line"/> Подтверждённая связь
            </p>
            <SmoothDisclosure label="Как читать линии"
              iconKind="information" className="reflect-mindspace-bottom-explain">
              <p>Восемь направлений показывают темы, а не качество или скорость
                вашего развития. Близость к центру и расстояние между узлами —
                способ размещения записей, не психологический показатель.</p>
              <p>Связи, отмеченные вами, имеют статус подтверждённых.
                Тонкие линии показывают происхождение цели или рекомендации;
                близость двух узлов не доказывает связь между ними.</p>
            </SmoothDisclosure>
          </div>
          {graph.truncated&&<p role="status" className="reflect-mindspace-warning">
            Карта ограничена первыми {graph.nodes.length} узлами. Часть данных не видна, но ничего не удалено.
          </p>}
        </>
      )}
      {selected&&!target&&(
        <aside key={selected.id} className="reflect-mindspace-inspector reflect-mindspace-inspector--animated"
          aria-label="Выбранный смысловой узел">
          <div className="reflect-mindspace-inspector-heading">
            <div>
              <small>{selected.archived?'Архив · ':''}{LABELS[selected.kind]} · {LABELS[selected.status]||'Сохранено'}</small>
              <h3>{selected.label}</h3>
            </div>
            <button type="button" onClick={()=>setSelectedId(null)}
              aria-label="Закрыть сведения об узле"><X size={18}/></button>
          </div>
          {selected.archived&&<p role="status">Архивная запись доступна только для просмотра. Восстановите её в исходном разделе, чтобы изменить.</p>}
          {selected.kind==='session'&&!selected.archived&&(
            <div className="reflect-mindspace-rename">
              {!editingTitle ? (
                <button type="button" onClick={()=>{
                  setEditingTitle(true);setTitleDraft(selected.label);
                }}><Pencil size={14} aria-hidden="true"/>
                  Изменить подпись на карте
                </button>
              ) : (
                <form onSubmit={saveTitle}>
                  <label>Подпись темы на карте
                    <input value={titleDraft} maxLength={90} disabled={busy}
                      onChange={event=>setTitleDraft(event.target.value)}/>
                  </label>
                  <button type="submit" disabled={busy||!titleDraft.trim()}>
                    <Check size={16} aria-hidden="true"/> Сохранить подпись
                  </button>
                  <button type="button" disabled={busy}
                    onClick={()=>setEditingTitle(false)}>
                    <X size={15} aria-hidden="true"/> Отмена
                  </button>
                </form>
              )}
              <small>Изменяется только название на карте, не текст сеанса.</small>
            </div>
          )}
          {selected.kind==='session'&&!selected.archived&&(
            <div className="reflect-mindspace-zone-editor">
              <p><ReflectContentIcon kind="context" size={16}/>
                Зона карты: <strong>{mindZoneLabel(selected.zone)}</strong>
                <small>{selected.zoneConfirmedByOwner
                  ? 'Закреплена вами'
                  : 'Предложена по названию темы'}</small>
              </p>
              <ReflectSelect label="Где показывать тему?"
                ariaLabel="Зона темы на карте"
                value={zoneDraft}
                disabled={busy}
                onChange={setZoneDraft}
                options={MINDSPACE_ZONES.map(zone=>[zone.id,zone.label])}/>
              <button type="button" disabled={busy}
                onClick={onSaveZone}>
                <Check size={15} aria-hidden="true"/> Закрепить зону
              </button>
            </div>
          )}
          {selected.kind==='proposal'&&(
            <p className="reflect-mindspace-warning">
              Это предложение модели из сохранённого ответа — не подтверждённая тема и не вывод о вас.
            </p>
          )}
          {selected.kind==='proposal'&&<SourceReplyIdentity {...identityContext}
            sessionId={selected.sourceRef?.sessionId} answerId={selected.sourceRef?.turnId}/>}
          {selected.kind==='goal'&&<LinkedGoalReplyIdentity {...identityContext} goals={goals} goalId={selected.refId}/>}
          {selected.kind==='session'&&<LastSavedSourceIdentity {...identityContext} sessionId={selected.refId}/>}
          {connected.length>0&&(
            <div className="reflect-mindspace-linked">
              <h4>Связано с</h4>
              {connected.map(edge=>{
                const other=graph.nodes.find(n=>n.id===(edge.from===selected.id?edge.to:edge.from));
                return <button type="button" key={edge.id} onClick={()=>chooseEdge(edge)}>
                  <Link2 size={16} aria-hidden="true"/>
                  <span>{edge.relationLabel}: <strong>{other?.label||'Источник недоступен'}</strong></span>
                  <Pencil size={14} aria-hidden="true"/>
                </button>;
              })}
            </div>
          )}
          <div className="reflect-mindspace-inspector-actions">
            {selected.kind==='session'&&!selected.archived&&(
              <button type="button" className="reflect-mindspace-primary"
                onClick={beginLink}><Link2 size={17}/> Связать с темой или целью</button>
            )}
            {onOpenSource&&(
              <button type="button" onClick={()=>onOpenSource(selected.sourceRef)}>
                Открыть источник <ArrowUpRight size={16}/>
              </button>
            )}
          </div>
        </aside>
      )}
      {source&&target&&!source.archived&&!target.archived&&(
        <section className="reflect-mindspace-editor" aria-label="Подтверждение смысловой связи">
          <header>
            <span className="reflect-mindspace-editor-path">
              <strong>{source.label}</strong><Link2 size={16}/><strong>{target.label}</strong>
            </span>
            <button type="button" onClick={reset} aria-label="Закрыть редактор связи"><X size={18}/></button>
          </header>
          <form onSubmit={onSave}>
            <ReflectSelect label="Как связаны эти темы?"
              ariaLabel="Тип смысловой связи" value={relation} disabled={busy}
              options={Object.entries(RELATIONS)} onChange={setRelation}/>
            <label>Почему вы видите связь? <small>Необязательно, до 400 символов</small>
              <textarea value={note} maxLength={400} rows={2} disabled={busy}
                placeholder="Ваша собственная формулировка…"
                onChange={event=>setNote(event.target.value)}/>
            </label>
            <div className="reflect-mindspace-editor-actions">
              <button type="submit" className="reflect-mindspace-primary" disabled={busy}>
                <Check size={17} aria-hidden="true"/>
                {busy?'Сохраняется…':editLinkId?'Сохранить изменение':'Подтвердить связь'}
              </button>
              {editLinkId&&(
                <button type="button" className="reflect-mindspace-danger"
                  disabled={busy} onClick={()=>setConfirmRemoval(true)}>
                  <Trash2 size={16}/> Удалить связь
                </button>
              )}
            </div>
          </form>
          {confirmRemoval&&(
            <div className="reflect-mindspace-remove-confirm" role="group"
              aria-label="Подтвердить удаление связи">
              Удалить только эту связь? Исходные темы и цели останутся.
              <button type="button" disabled={busy} onClick={onRemove}>Да, удалить связь</button>
              <button type="button" disabled={busy} onClick={()=>setConfirmRemoval(false)}>Отмена</button>
            </div>
          )}
        </section>
      )}
      {notice&&<p className="reflect-mindspace-notice" role="status"><Check size={17}/>{notice}</p>}
      {error&&<p className="reflect-mindspace-warning" role="alert">{error}</p>}
      <footer className="reflect-mindspace-footer">
        <span><CircleHelp size={14} aria-hidden="true"/> Содержимое хранится в вашем аккаунте. История не отправляется Grok с этой страницы.</span>
        {onOpenJourney&&<button type="button" onClick={onOpenJourney}>
          <GitBranch size={15}/> Посмотреть развитие по времени
        </button>}
      </footer>
    </section>
  );
}
