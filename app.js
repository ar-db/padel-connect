/* Padel Connect — verified profiles and match planner. */
(() => {
  'use strict';
  const cfg=window.PADEL_CONFIG||{}, APP_URL='https://ar-db.github.io/padel-connect/';
  const $=id=>document.getElementById(id), esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const isAnyClub=value=>String(value??'').trim().toLowerCase()==='any';
  const locationValue=value=>isAnyClub(value)?'Any':value.trim();
  const locationLabel=value=>isAnyClub(value)?'Any · Club to be decided':value;
  const state={client:null,user:null,profile:null,group:null,member:null,matches:[],members:[],clubs:[],dashboardRevision:null,editing:null,refreshing:null,route:0,refreshTimer:null,expiryTimer:null};
  // Match date and start time are stored as Málaga wall-clock values, not UTC.
  const madridClock=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Madrid',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
  function madridNow(){const p=Object.fromEntries(madridClock.formatToParts(new Date()).map(({type,value})=>[type,value]));return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;}
  const dateToday=()=>madridNow().slice(0,10);
  const matchStart=m=>`${m.match_date}T${m.start_time.length===5?m.start_time+':00':m.start_time.slice(0,8)}`;
  const isUpcoming=(m,now=madridNow())=>matchStart(m)>now;
  const formatDate=d=>new Date(d+'T12:00:00Z').toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'short',timeZone:'Europe/Madrid'});
  const timeLabel=(t,d)=>{const [h,m]=t.split(':').map(Number);const fmt=n=>`${String(Math.floor(n/60)%24).padStart(2,'0')}:${String(n%60).padStart(2,'0')}`;return `${fmt(h*60+m)}–${fmt(h*60+m+d)}`;};
  const toast=(msg,bad=false)=>{const el=$('toast');el.textContent=msg;el.style.background=bad?'#8b3d35':'#173b30';el.classList.add('show');clearTimeout(toast.timer);toast.timer=setTimeout(()=>el.classList.remove('show'),4800);};
  const status=s=>{$('connection-label').textContent=s;$('connection-label').classList.toggle('is-connected',s==='Connected');};
  const panel=id=>{$('hero').classList.toggle('dashboard-hero',id==='app-panel');for(const p of ['auth-panel','profile-panel','setup-panel','app-panel'])$(p).classList.toggle('hidden',p!==id);$('leave-group').classList.toggle('hidden',id!=='app-panel');$('sign-out').classList.toggle('hidden',!state.user);$('group-admin-controls').classList.toggle('hidden',id!=='app-panel'||!state.member?.is_admin);};
  const rpc=async(fn,args={})=>{const {data,error}=await state.client.rpc(fn,args);if(error)throw error;return data;};
  const run=async(button,fn)=>{if(button?.disabled)return;if(button)button.disabled=true;try{await fn();}catch(e){console.error(e);toast(e.message||'Something went wrong. Please try again.',true);}finally{if(button)button.disabled=false;}};
  const normalizeEmail=value=>String(value??'').trim().toLowerCase();
  const pendingKey='padel_pending_email_verification';
  function pendingEmail(){try{const p=JSON.parse(localStorage.getItem(pendingKey)||'null');if(p&&Date.now()-p.at<3600000)return p.email;}catch{}localStorage.removeItem(pendingKey);return null;}
  function checkProfile(profile,user){if(!profile||profile.user_id!==user.id||normalizeEmail(profile.email)!==normalizeEmail(user.email))throw new Error('Profile identity mismatch. Sign out and verify the correct email.');return profile;}
  const storedKey=()=>`padel_group_id:${state.user?.id}`;
  function stopGroup(){clearInterval(state.refreshTimer);clearInterval(state.expiryTimer);state.refreshTimer=null;state.expiryTimer=null;state.group=null;state.member=null;state.matches=[];state.members=[];state.clubs=[];state.dashboardRevision=null;state.editing=null;}
  function showAuth(linking=false){panel('auth-panel');$('auth-heading').innerHTML=linking?'Keep your existing<br><span>player identity.</span>':'Sign in with<br><span>your email.</span>';$('auth-description').textContent=linking?'Link an email to the existing player on this browser to preserve groups and admin rights. To register a different person, sign out first.':'Enter your email and we’ll send a secure sign-in link. No password required.';$('email-form').classList.remove('hidden');$('email-sent-panel').classList.add('hidden');status(linking?'Secure your account':'Email verification required');}
  // Supabase returns the email link's verified session. Never trust a browser-only verified flag.
  async function authenticate(session){
    const epoch=++state.route;
    stopGroup();state.user=session?.user||null;state.profile=null;
    $('profile-name').value='';$('verified-account').textContent='';$('verified-account').classList.add('hidden');
    panel(null);
    if(!session){showAuth();return;}
    if(session.user.is_anonymous){showAuth(true);return;}
    status('Loading your profile…');
    // Validate the authenticated user with Auth, not just local session data.
    const {data,error}=await state.client.auth.getUser();
    if(epoch!==state.route)return;
    if(error)throw error;
    if(!data.user||data.user.id!==session.user.id||normalizeEmail(data.user.email)!==normalizeEmail(session.user.email))throw new Error('The signed-in account changed. Sign out and verify the correct email.');
    state.user=data.user;
    if(!state.user?.email_confirmed_at||state.user.is_anonymous){showAuth(!!state.user?.is_anonymous);return;}
    const email=normalizeEmail(state.user.email), expected=pendingEmail();
    if(!email||expected&&expected!==email)throw new Error('The verified email does not match the requested login. Sign out and open the correct email link.');
    localStorage.removeItem(pendingKey);
    $('verified-account').textContent=`Signed in as ${email}`;$('verified-account').classList.remove('hidden');
    const profile=await rpc('get_my_padel_profile');
    if(epoch!==state.route)return;
    state.profile=profile?checkProfile(profile,state.user):null;
    if(!profile){$('profile-email').textContent=email;$('profile-name').value='';panel('profile-panel');status('Verified · set up profile');return;}
    await routeGroups();
  }
  async function routeGroups(forcePicker=false){
    const epoch=state.route, groups=await rpc('get_my_padel_groups');
    if(epoch!==state.route)return;
    status('Connected');$('profile-greeting').textContent=`Welcome, ${state.profile.display_name}.`;
    const invite=new URLSearchParams(location.search).get('invite')||localStorage.getItem('padel_pending_invite');
    localStorage.removeItem('padel_pending_invite');
    const invited=invite&&groups.find(g=>g.invite_code.toUpperCase()===invite.toUpperCase());
    if(!forcePicker&&invited){await enterGroup(invited);return;}
    if(!forcePicker&&!invite){const remembered=localStorage.getItem(storedKey());const chosen=groups.find(g=>g.group_id===remembered)||(groups.length===1?groups[0]:null);if(chosen){await enterGroup(chosen);return;}}
    panel('setup-panel');if(invite){$('join-code').value=invite;document.querySelector('[data-tab="join"]').click();}
    const box=$('my-groups-panel');box.classList.toggle('hidden',!groups.length);box.innerHTML=`<div class="panel-kicker">YOUR GROUPS</div><div class="my-groups-list">${groups.map((g,i)=>`<button class="my-group-button" type="button" data-group="${i}"><strong>${esc(g.group_name)}</strong><span>${g.is_admin?'Admin':'Member'} · Open →</span></button>`).join('')}</div>`;
    box.querySelectorAll('[data-group]').forEach(b=>b.onclick=()=>run(b,()=>enterGroup(groups[Number(b.dataset.group)])));
  }
  async function enterGroup(g){
    const epoch=state.route;const info=await rpc('get_my_padel_group',{p_group_id:g.group_id});if(epoch!==state.route)return;
    stopGroup();state.group={id:info.group_id,name:info.group_name,invite_code:info.invite_code};state.member={id:info.member_id,display_name:info.display_name,is_admin:info.is_admin};
    localStorage.setItem(storedKey(),info.group_id);localStorage.removeItem('padel_group_id');
    const url=new URL(location.href);if(url.searchParams.has('invite')){url.searchParams.delete('invite');history.replaceState(null,'',url);}
    $('group-title').textContent=info.group_name;$('group-code-label').textContent=`INVITE ${info.invite_code} · ${state.profile.display_name}`;
    resetEditor();$('match-list').renderSignature=null;$('match-list').innerHTML='<p class="muted">Loading matches…</p>';panel('app-panel');await refresh({includeDashboard:true});
    if(epoch===state.route && state.group?.id===info.group_id){
      state.refreshTimer=setInterval(refreshVisibleGroup,60_000);
      // Expire cached cards between network polls, including while offline.
      state.expiryTimer=setInterval(()=>{if(!document.hidden)pruneExpiredMatches();},15_000);
    }
  }
  function setMatchFormOpen(open){$('match-form').classList.toggle('mobile-collapsed',!open);const toggle=$('toggle-match-form');toggle.ariaExpanded=String(open);toggle.innerHTML=open?'Hide match form <span>−</span>':state.editing?'Continue editing <span>+</span>':'Create a match <span>+</span>'; }
  function resetEditor(){state.editing=null;setMatchFormOpen(false);$('match-form').reset();$('match-date').min=dateToday();$('match-date').value=dateToday();$('match-form-title').textContent='Create a match';$('save-match').innerHTML='Create match <span>+</span>';$('cancel-edit').classList.add('hidden');}
  function pruneExpiredMatches(){
    const now=madridNow(), upcoming=state.matches.filter(m=>isUpcoming(m,now));
    if(upcoming.length===state.matches.length)return;
    state.matches=upcoming;
    if(state.editing&&!upcoming.some(m=>m.id===state.editing))resetEditor();
    renderMatches();
  }
  function refreshVisibleGroup(){
    if(document.hidden||!state.group)return;
    const id=state.group.id,epoch=state.route;
    // Remove expired cached matches even if the network is unavailable or slow.
    pruneExpiredMatches();
    if(state.refreshing?.id===id)return;
    refresh().catch(e=>{if(epoch===state.route&&id===state.group?.id){console.warn(e);status('Refresh failed');}});
  }
  document.addEventListener('visibilitychange',refreshVisibleGroup);
  window.addEventListener('focus',refreshVisibleGroup);
  async function refresh({includeDashboard=false}={}){
    const id=state.group?.id, epoch=state.route;
    if(!id)return;
    pruneExpiredMatches();
    while(state.refreshing?.id===id){
      await state.refreshing.done;
      if(id!==state.group?.id||epoch!==state.route)return;
    }
    let release;
    const ticket={id,done:new Promise(resolve=>{release=resolve;})};
    state.refreshing=ticket;
    try{
      const {matches,dashboard,revision}=await rpc('get_padel_board',{
        p_group_id:id,
        p_known_revision:includeDashboard ? null : state.dashboardRevision
      });
      if(epoch!==state.route||id!==state.group?.id)return;
      const now=madridNow();
      state.matches=(matches||[]).filter(m=>isUpcoming(m,now));
      if(state.editing&&!state.matches.some(m=>m.id===state.editing))resetEditor();
      if(dashboard)renderDashboard(dashboard);
      state.dashboardRevision=revision;
      renderMatches();
      status('Connected');
    }
    catch(e){if(epoch===state.route&&id===state.group?.id&&/not a member/i.test(e.message)){++state.route;stopGroup();localStorage.removeItem(storedKey());panel('setup-panel');await routeGroups(true);toast('This group is no longer available.');return;}throw e;}
    finally{if(state.refreshing===ticket)state.refreshing=null;release();}
  }
  function renderDashboard(dashboard){
    state.clubs=dashboard.clubs||[];
    state.members=dashboard.members||[];
    renderCrew(state.members);
    $('match-clubs').innerHTML='<option value="Any">Club to be decided</option>'+state.clubs.filter(c=>!isAnyClub(c.name)).map(c=>`<option value="${esc(c.name)}">${esc(c.area||'')}</option>`).join('');
    $('club-list').innerHTML=state.clubs.map(c=>`<span class="club-pill">${esc(c.name)}${c.area?`<small>· ${esc(c.area)}</small>`:''}</span>`).join('')||'<span class="muted">No saved clubs yet.</span>';
  }
  function renderCrew(members){$('member-count').textContent=`${members.length} players`;$('crew-count').textContent=members.length;$('crew-list').innerHTML=members.map(m=>`<div class="crew-person"><div class="avatar">${esc(m.display_name.slice(0,2).toUpperCase())}</div><div class="crew-person-info"><strong>${esc(m.display_name)}</strong>${m.id===state.member.id?'<small>You'+(state.member.is_admin?' · Admin':'')+'</small>':''}</div>${state.member.is_admin&&m.id!==state.member.id?`<button class="remove-member-button" data-member="${esc(m.id)}">Remove</button>`:''}</div>`).join('');$('crew-list').querySelectorAll('[data-member]').forEach(b=>b.onclick=()=>run(b,async()=>{if(!confirm('Remove this member and their match positions from this group?'))return;await rpc('remove_padel_group_member',{p_group_id:state.group.id,p_member_id:b.dataset.member});await refresh({includeDashboard:true});toast('Member removed.');}));}
  function renderMatches(){
    const list=$('match-list');
    const expanded=new Set(Array.from(list.querySelectorAll('.match-options[open]'),d=>d.dataset.match));
    const html=state.matches.map((m,i)=>{
      const players=m.players||[],me=players.find(p=>p.member_id===state.member.id),empty=[1,2,3,4].filter(n=>!players.some(p=>p.slot===n));
      const teamName=n=>`Team ${n<3?'A':'B'} · Player ${n%2?1:2}`;
      const available=m.can_manage&&!m.registration_closed&&empty.length
        ?state.members.filter(member=>member.id!==state.member.id&&!players.some(player=>player.member_id===member.id))
        :[];
      const addOptions=available.length
        ?(me?'':`<option value="${esc(state.member.id)}">Join as yourself</option>`)+available.map(member=>`<option value="${esc(member.id)}">${esc(member.display_name)}</option>`).join('')
        :'';
      const slot=n=>{
        const p=players.find(x=>x.slot===n);
        if(p){
          const own=p.member_id===state.member.id;
          const remove=m.can_manage||own
            ?`<button type="button" class="slot-remove" data-act="leave" data-index="${i}" data-player="${esc(p.member_id)}" aria-label="${own?'Leave match':'Remove '+esc(p.display_name)}"><span class="slot-remove-icon" aria-hidden="true"><span class="slot-remove-mark"></span></span></button>`
            :'';
          return `<div class="match-player occupied" data-position="${n}" aria-label="${teamName(n)}: ${esc(p.display_name)}${own?', you':''}"><span class="avatar" aria-hidden="true">${esc(p.display_name.slice(0,2).toUpperCase())}</span><strong${m.can_manage||own&&!m.registration_closed?' class="drag-player"':''}>${esc(p.display_name)}</strong>${own?'<small class="you-label">You</small>':''}${remove}</div>`;
        }
        if(addOptions)return `<select class="add-player" data-position="${n}" data-index="${i}" data-slot="${n}" aria-label="Add player · ${teamName(n)}"><option value="">+ Add player</option>${addOptions}</select>`;
        const text=m.registration_closed?'Closed':me?'Open spot':'Join';
        return `<button type="button" class="match-player vacant" data-position="${n}" data-act="join" data-index="${i}" data-slot="${n}" aria-label="${text} · ${teamName(n)}" ${me||m.registration_closed?'disabled':''}><span class="empty-avatar" aria-hidden="true">${m.registration_closed?'–':'+'}</span><strong>${text}</strong><small aria-hidden="true">${n%2?1:2}</small></button>`;
      };
      const label=players.length===4?'4/4 · Full':m.registration_closed?`${players.length}/4 · Closed`:`${players.length}/4 · ${4-players.length} ${4-players.length===1?'spot':'spots'} left`;
      const moveControls=players.filter(p=>m.can_manage||(!m.registration_closed&&empty.length&&p.member_id===state.member.id)).map(p=>`<div class="player-management"><div class="managed-player"><strong>${esc(p.display_name)}</strong><small>${teamName(p.slot)}</small></div><select class="move-player" aria-label="Move ${esc(p.display_name)}" data-index="${i}" data-player="${esc(p.member_id)}"><option value="">Move to…</option>${[1,2,3,4].filter(n=>n!==p.slot&&(m.can_manage||empty.includes(n))).map(n=>`<option value="${n}">${empty.includes(n)?teamName(n):'Swap with '+esc(players.find(other=>other.slot===n).display_name)}</option>`).join('')}</select></div>`).join('');
      const management=m.can_manage?`<div class="match-management"><button type="button" class="secondary-button" data-act="edit" data-index="${i}">Edit match</button><button type="button" class="secondary-button" data-act="${m.registration_closed?'open':'close'}" data-index="${i}">${m.registration_closed?'Reopen':'Close sign-up'}</button><button type="button" class="remove-member-button" data-act="cancel" data-index="${i}">Cancel match</button></div>`:'';
      const booked=m.court_booked===true&&!isAnyClub(m.location);
      const courtControl=m.can_manage&&!isAnyClub(m.location)?`<button type="button" class="court-toggle ${booked?'is-booked':''}" data-act="court" data-index="${i}" aria-label="Court booked at ${esc(m.location)}" aria-pressed="${booked}" title="${booked?'Clear court confirmation':'Confirm court booking and notify players'}"><span class="court-chip"><span aria-hidden="true" class="court-dot">${booked?'✓':''}</span>${booked?'Booked!':'Mark booked'}</span></button>`:`<span class="court-readonly ${booked?'is-booked':''}"><span class="court-chip"><span aria-hidden="true" class="court-dot">${booked?'✓':''}</span>${booked?'Booked!':isAnyClub(m.location)?'Club pending':'Not booked'}</span></span>`;
      return `<article class="match-card"><div class="match-top"><div><div class="match-date">${esc(formatDate(m.match_date))}</div><h4>${esc(timeLabel(m.start_time,m.duration))} <small>· ${m.duration} min</small></h4></div><span class="match-status ${players.length===4?'full':m.registration_closed?'closed':'open'}">${label}</span></div><div class="court-row"><p class="match-location">${esc(locationLabel(m.location))}</p>${courtControl}</div><div class="match-teams" data-index="${i}"><div class="team"><div class="team-label">TEAM A</div><div class="team-players">${slot(1)}${slot(2)}</div></div><div class="vs" aria-hidden="true">VS</div><div class="team"><div class="team-label">TEAM B</div><div class="team-players">${slot(3)}${slot(4)}</div></div></div><div class="match-actions"><button type="button" class="secondary-button share-match" data-act="share" data-index="${i}">WhatsApp ↗</button>${moveControls||management?`<details class="match-options" data-match="${esc(m.id)}"${expanded.has(String(m.id))?' open':''}><summary>Match options</summary><div class="options-content">${moveControls}${management}</div></details>`:''}</div></article>`;
    }).join('')||'<div class="empty-matches"><strong>No upcoming matches</strong><p>Create a new match for your crew.</p></div>';
    // Keep open controls and keyboard focus intact on unchanged polling responses.
    const signature=html.replace(/(<details class="match-options" data-match="[^"]*") open>/g,'$1>');
    if(list.renderSignature===signature)return;
    list.renderSignature=signature;
    list.innerHTML=html;
    $('match-list').querySelectorAll('[data-act]').forEach(b=>b.onclick=()=>{const m=state.matches[Number(b.dataset.index)];if(!m)return;if(!isUpcoming(m)){pruneExpiredMatches();toast('This match has already started.');return;}if(b.dataset.act==='share'){share(matchMessage(m));return;}if(b.dataset.act==='edit'){editMatch(m);return;}run(b,()=>matchAction(m,b.dataset.act,Number(b.dataset.slot)||null,b.dataset.player||null));});
    list.querySelectorAll('.add-player').forEach(select=>select.onchange=()=>{
      const member=select.value,match=state.matches[Number(select.dataset.index)];
      if(!member||!match)return;
      run(select,async()=>{
        try{await matchAction(match,'join',Number(select.dataset.slot),member===state.member.id?null:member);}
        finally{select.value='';}
      });
    });
    list.querySelectorAll('.match-teams').forEach(bindPlayerDrag);
    list.querySelectorAll('.move-player').forEach(s=>s.onchange=()=>{if(!s.value)return;const m=state.matches[Number(s.dataset.index)];if(m){const slot=Number(s.value);run(s,async()=>{try{await switchPlayer(m,s.dataset.player,slot);}finally{s.value='';}});}});
  }
  function bindPlayerDrag(board){
    let drag;
    const targetAt=event=>{
      const slot=document.elementFromPoint(event.clientX,event.clientY)?.closest('[data-position]');
      if(!board.contains(slot)||slot===drag.source)return null;
      if(slot.classList.contains('occupied')&&!drag.match.can_manage)return null;
      return slot;
    };
    const finish=()=>{
      drag.source.classList.remove('drag-source');
      drag.target?.classList.remove('drag-target');
      drag.preview?.remove();
      drag=null;
    };
    board.onpointerdown=event=>{
      if(event.button!==0||drag||event.target.closest('button'))return;
      const source=event.target.closest('.occupied');
      if(!source?.querySelector('.drag-player'))return;
      const match=state.matches[Number(board.dataset.index)];
      const player=match?.players?.find(p=>p.slot===Number(source.dataset.position));
      if(!player)return;
      drag={id:event.pointerId,match,source,player,x:event.clientX,y:event.clientY,target:null,active:false};
      board.setPointerCapture(event.pointerId);
    };
    board.onpointermove=event=>{
      if(drag?.id!==event.pointerId)return;
      if(!drag.active&&Math.hypot(event.clientX-drag.x,event.clientY-drag.y)<6)return;
      if(!drag.active){
        const preview=document.createElement('div');
        preview.className='match-player occupied drag-preview';
        preview.setAttribute('aria-hidden','true');
        preview.style.width=drag.source.getBoundingClientRect().width+'px';
        const name=document.createElement('strong');
        name.textContent=drag.player.display_name;
        const action=document.createElement('span');
        action.className='drag-preview-action';
        preview.append(drag.source.querySelector('.avatar').cloneNode(true),name,action);
        board.append(preview);
        drag.preview=preview;
        drag.action=action;
        drag.active=true;
        drag.source.classList.add('drag-source');
      }
      const previewWidth=drag.preview.offsetWidth;
      const left=Math.max(4,Math.min(event.clientX-previewWidth/2,document.documentElement.clientWidth-previewWidth-4));
      const top=event.clientY>=drag.preview.offsetHeight+16
        ?event.clientY-drag.preview.offsetHeight-12
        :event.clientY+16;
      drag.preview.style.transform=`translate(${left}px,${top}px)`;
      const target=targetAt(event);
      if(target!==drag.target){
        drag.target?.classList.remove('drag-target');
        drag.target=target;
        target?.classList.add('drag-target');
        drag.action.textContent=target?(target.classList.contains('occupied')?'Swap here':'Move here'):'';
      }
    };
    board.onpointerup=event=>{
      if(drag?.id!==event.pointerId)return;
      const {match,player}=drag,target=drag.active&&targetAt(event);
      finish();
      if(target)run(null,()=>switchPlayer(match,player.member_id,Number(target.dataset.position)));
    };
    board.onpointercancel=board.onlostpointercapture=event=>{if(drag?.id===event.pointerId)finish();};
  }
  async function switchPlayer(match,member,slot){
    const from=match.players.find(player=>player.member_id===member);
    const to=match.players.find(player=>player.slot===slot);
    if(!from||from.slot===slot)return;
    if(!to)return matchAction(match,'move',slot,member);
    if(!match.can_manage||!isUpcoming(match))return;
    try{
      await rpc('swap_padel_match_players',{
        p_group_id:state.group.id,p_match_id:match.id,p_member_id:member,p_from_slot:from.slot,
        p_other_member_id:to.member_id,p_to_slot:slot
      });
      toast('Players switched.');
    }finally{await refresh();}
  }
  async function matchAction(m,act,slot,member){
    if(!isUpcoming(m)){pruneExpiredMatches();throw new Error('This match has already started.');}
    try{if(act==='court'){const next=!m.court_booked;if(!confirm(next?'Confirm that the court has been booked? All registered players will be notified by email.':'Clear the court booking confirmation? This does not cancel your actual court reservation.'))return;await rpc('set_padel_court_booked',{p_group_id:state.group.id,p_match_id:m.id,p_booked:next,p_schedule_revision:m.schedule_revision});toast(next?'Court marked booked. Players will be emailed.':'Court confirmation cleared.');return;}if(['join','leave','move'].includes(act)){if(act==='leave'&&member!==state.member.id&&!confirm('Remove this player?'))return;await rpc('change_padel_match_player',{p_group_id:state.group.id,p_match_id:m.id,p_action:act,p_slot:slot,p_member_id:member});}else{if(act==='cancel'&&!confirm('Cancel this match for all players?'))return;await rpc('manage_padel_match',{p_group_id:state.group.id,p_match_id:m.id,p_action:act});}toast('Match updated.');}finally{await refresh();}
  }
  function editMatch(m){state.editing=m.id;setMatchFormOpen(true);$('match-form-title').textContent='Edit match';$('match-date').value=m.match_date;$('match-time').value=m.start_time.slice(0,5);$('match-duration').value=m.duration;$('match-location').value=m.location;$('save-match').innerHTML='Save changes <span>→</span>';$('cancel-edit').classList.remove('hidden');$('match-form').scrollIntoView({behavior:'smooth',block:'center'});}
  function inviteUrl(){const u=new URL(APP_URL);u.searchParams.set('invite',state.group.invite_code);return u.href;}
  function matchMessage(m){const names=[1,2,3,4].map(n=>m.players.find(p=>p.slot===n)?.display_name||'Open');return `🎾 ${state.group.name}\n${formatDate(m.match_date)} · ${timeLabel(m.start_time,m.duration)} (${m.duration} min)\n${locationLabel(m.location)} · ${m.court_booked?'Court booked':'Court not confirmed'}\nTeam A: ${names[0]} / ${names[1]}\nTeam B: ${names[2]} / ${names[3]}\n${m.players.length}/4 players${m.registration_closed?' · Registration closed':''}\n${inviteUrl()}`;}
  function share(text){window.open(`https://wa.me/?text=${encodeURIComponent(text)}`,'_blank','noopener,noreferrer');}
  $('year').textContent=new Date().getFullYear();
  $('match-time').innerHTML=Array.from({length:11},(_,i)=>{const n=17*60+i*30,t=`${String(Math.floor(n/60)).padStart(2,'0')}:${String(n%60).padStart(2,'0')}`;return `<option value="${t}">${t}</option>`;}).join('');
  $('email-form').onsubmit=e=>{e.preventDefault();run($('send-code-button'),async()=>{
    if(!state.client)throw new Error('Configure your Supabase URL and public key in config.js first.');
    const email=$('auth-email').value.trim().toLowerCase(),{data,error}=await state.client.auth.getSession();if(error)throw error;
    // Retain invite context on the same browser; use exact authorized redirect URL.
    const invite=new URLSearchParams(location.search).get('invite');if(invite)localStorage.setItem('padel_pending_invite',invite);
    if(data.session&&!data.session.user.is_anonymous)throw new Error('Sign out before signing in with a different email.');
    if(data.session?.user?.is_anonymous&&pendingEmail()&&pendingEmail()!==email)throw new Error('Finish the previous verification, or sign out to use a different account.');
    if(data.session?.user?.is_anonymous&&!confirm('Link this email to the existing player account on this browser? To create a separate account, cancel and sign out first.'))return;
    localStorage.setItem(pendingKey,JSON.stringify({email,at:Date.now()}));
    const result=data.session?.user?.is_anonymous?await state.client.auth.updateUser({email},{emailRedirectTo:APP_URL}):await state.client.auth.signInWithOtp({email,options:{shouldCreateUser:true,emailRedirectTo:APP_URL}});if(result.error){localStorage.removeItem(pendingKey);throw result.error;}
    $('email-form').classList.add('hidden');$('email-sent-panel').classList.remove('hidden');$('email-sent-address').textContent=email;toast('Check your email for the sign-in link.');
  });};
  $('change-email-button').onclick=()=>{$('email-sent-panel').classList.add('hidden');$('email-form').classList.remove('hidden');};
  $('profile-form').onsubmit=e=>{e.preventDefault();run(e.submitter,async()=>{const epoch=state.route,user=state.user;if(!user||user.is_anonymous)throw new Error('Verify your email first.');const profile=await rpc('register_my_padel_profile',{p_display_name:$('profile-name').value.trim(),p_expected_email:normalizeEmail(user.email),p_expected_user_id:user.id});if(epoch!==state.route)return;state.profile=checkProfile(profile,user);$('profile-name').value='';await routeGroups();});};
  document.querySelectorAll('.tab').forEach(t=>t.onclick=()=>{document.querySelectorAll('.tab').forEach(x=>x.classList.toggle('active',x===t));$('join-form').classList.toggle('hidden',t.dataset.tab!=='join');$('create-form').classList.toggle('hidden',t.dataset.tab!=='create');});
  $('join-form').onsubmit=e=>{e.preventDefault();run(e.submitter,async()=>{const g=await rpc('join_padel_group',{p_invite_code:$('join-code').value.trim(),p_display_name:state.profile.display_name});await enterGroup(g);});};
  $('create-form').onsubmit=e=>{e.preventDefault();run(e.submitter,async()=>{const g=await rpc('create_padel_group',{p_group_name:$('new-group-name').value.trim(),p_display_name:state.profile.display_name});await enterGroup(g);});};
  $('match-form').onsubmit=e=>{e.preventDefault();run(e.submitter,async()=>{if(state.editing&&!state.matches.some(m=>m.id===state.editing&&isUpcoming(m))){resetEditor();pruneExpiredMatches();throw new Error('This match has already started or is no longer available.');}await rpc('save_padel_match',{p_group_id:state.group.id,p_match_id:state.editing,p_match_date:$('match-date').value,p_start_time:$('match-time').value,p_duration:Number($('match-duration').value),p_location:locationValue($('match-location').value)});toast(state.editing?'Match updated.':'Match created. You joined Team A · Player 1.');resetEditor();await refresh();});};
  $('choose-any-club').onclick=()=>{$('match-location').value='Any';};
  $('toggle-match-form').onclick=()=>setMatchFormOpen($('toggle-match-form').ariaExpanded!=='true');$('cancel-edit').onclick=resetEditor;$('refresh-matches').onclick=e=>run(e.currentTarget,()=>refresh({includeDashboard:true}));
  $('club-form').onsubmit=e=>{e.preventDefault();run(e.submitter,async()=>{await rpc('add_padel_club',{p_group_id:state.group.id,p_name:$('club-name').value.trim(),p_area:$('club-area').value.trim()||null});$('club-form').reset();await refresh({includeDashboard:true});toast('Club added.');});};
  $('copy-invite').onclick=e=>run(e.currentTarget,async()=>{await navigator.clipboard.writeText(inviteUrl());toast('Invite copied.');});$('share-whatsapp').onclick=()=>share(`Join our private Padel Connect crew: ${inviteUrl()}`);
  $('leave-group').onclick=e=>run(e.currentTarget,async()=>{++state.route;stopGroup();localStorage.removeItem(storedKey());await routeGroups(true);});
  $('delete-group').onclick=e=>run(e.currentTarget,async()=>{
    if(!state.group||!state.member?.is_admin)return;
    const {id,name}=state.group, epoch=state.route;
    if(!confirm(`Permanently delete "${name}"?\n\nAll matches, player positions, saved clubs and memberships in this group will be deleted for everyone. User accounts and other groups will not be affected. This cannot be undone.`))return;
    await rpc('delete_padel_group',{p_group_id:id});
    if(epoch!==state.route||state.group?.id!==id)return;
    ++state.route;stopGroup();localStorage.removeItem(storedKey());
    $('my-groups-panel').innerHTML='';$('my-groups-panel').classList.add('hidden');
    panel('setup-panel');toast('Group deleted.');await routeGroups(true);
  });
  $('sign-out').onclick=e=>run(e.currentTarget,async()=>{const {error}=await state.client.auth.signOut({scope:'local'});if(error)throw error;localStorage.removeItem('padel_pending_invite');localStorage.removeItem(pendingKey);$('auth-email').value='';await authenticate(null);});
  async function init(){
    if(!cfg.SUPABASE_URL||cfg.SUPABASE_URL.includes('YOUR-')||!cfg.SUPABASE_ANON_KEY||cfg.SUPABASE_ANON_KEY.includes('YOUR_')){showAuth();status('Setup required');$('auth-description').textContent='Keep your existing configured config.js or add your Supabase URL and public key.';return;}
    state.client=window.supabase.createClient(cfg.SUPABASE_URL,cfg.SUPABASE_ANON_KEY,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}});
    const pending=localStorage.getItem('padel_pending_invite');if(pending&&!new URLSearchParams(location.search).has('invite')){const url=new URL(location.href);url.searchParams.set('invite',pending);history.replaceState(null,'',url);}
    const {data,error}=await state.client.auth.getSession();if(error)throw error;
    if(data.session&&!data.session.user.is_anonymous)localStorage.removeItem('padel_pending_invite');
    // Event callback is deferred so no Supabase calls are made while its auth lock is held.
    state.client.auth.onAuthStateChange((event,session)=>{if(event==='SIGNED_OUT'&&state.user)setTimeout(()=>authenticate(null).catch(fail),0);else if((event==='SIGNED_IN'||event==='USER_UPDATED')&&session&&(!state.user||state.user.id!==session.user.id||state.user.is_anonymous!==session.user.is_anonymous||normalizeEmail(state.user.email)!==normalizeEmail(session.user.email)||state.user.email_confirmed_at!==session.user.email_confirmed_at))setTimeout(()=>authenticate(session).catch(fail),0);});
    await authenticate(data.session);
  }
  function fail(e){console.error(e);status('Setup or login error');toast(e.message||'Unable to connect.',true);if(!state.user)showAuth();else {panel('auth-panel');$('email-form').classList.add('hidden');$('email-sent-panel').classList.add('hidden');$('auth-heading').textContent='Could not load your account';$('auth-description').textContent=`${e.message||'Unable to load your account.'} Sign out and verify the correct email, or contact the administrator.`;}}
  init().catch(fail);
})();
