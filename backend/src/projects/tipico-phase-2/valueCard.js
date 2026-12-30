import {createCanvas} from '@napi-rs/canvas';

const bg='#090e14',white='#f6f8fa',soft='#b9c7d9',rule='#607082';
const lime='#e0ff19',green='#54ef97',blue='#38bafa',red='#ff817e';
const tones={fd:blue,tp:red,fair:green,neutral:white};
const width=1120;
const font=size=>'bold '+size+'px "DejaVu Sans", sans-serif';

// The buttons belong to Telegram's inline keyboard, never to this bitmap.
export function renderValueCard(card) {
  const {value,previous,title,alert,start,game,player,columns,history,notes,oddsHeading}=card;
  const canvas=createCanvas(width,1);
  const c=canvas.getContext('2d');
  const measure=(s,size)=>{c.font=font(size);return c.measureText(String(s)).width;};
  const split=(s,size)=>{
    if (measure(s,32)<=990) return [s];
    const words=s.split(' ');
    const lines=[''];
    for(const word of words){
      const next=(lines.at(-1)+' '+word).trim();
      if(lines.at(-1) && measure(next,size)>990 && lines.length<3) lines.push(word);
      else lines[lines.length-1]=next;
    }
    return lines;
  };
  const teams=split(game,36),pick=split(player,36);
  const header=previous||title&&value?132:104;
  const infoHeight=54+(teams.length+pick.length)*50+14+notes.length*39;
  const priceHeight=columns.length?174:0;
  const height=header+infoHeight+priceHeight+(history.length?86+54*history.length:12);
  canvas.height=height;
  c.fillStyle=bg;c.fillRect(0,0,width,height);
  c.textBaseline='middle';c.lineCap='round';c.lineJoin='round';
  function text(s,x,y,size,color=white,max=width-40,align='center') {
    const w=measure(s,size);
    c.font=font(Math.min(size,Math.max(18,Math.floor(size*max/(w||1)))));
    c.fillStyle=color;c.textAlign=align;
    c.fillText(String(s),x,y,max);
  }
  function line(x,y,a,b,color=rule,thickness=2) {
    c.strokeStyle=color;c.lineWidth=thickness;c.beginPath();c.moveTo(x,y);c.lineTo(a,b);c.stroke();
  }
  function circle(x,y,r,color,stroke=0) {
    c.beginPath();c.arc(x,y,r,0,2*Math.PI);
    if(stroke){c.strokeStyle=color;c.lineWidth=stroke;c.stroke();}
    else {c.fillStyle=color;c.fill();}
  }
  // Draw the recognition icons locally so missing emoji fonts cannot result
  // in an empty square or require a network request on the send path.
  function icon(kind,y) {
    const x=62;
    if(kind==='ball') {
      circle(x,y,21,'#ff9e37');
      line(x-20,y,x+20,y,'#673825',3);line(x,y-20,x,y+20,'#673825',3);
      for(const d of [-1,1]){
        c.beginPath();c.moveTo(x+d*14,y-16);c.quadraticCurveTo(x+d*2,y,x+d*14,y+16);c.stroke();
      }
    } else if(kind==='clock') {
      circle(x,y,18,soft,4);line(x,y,x,y-11,soft,4);line(x,y,x+10,y+5,soft,4);
    } else {
      circle(x,y,21,'#ff5663');circle(x,y,15,white);circle(x,y,9,'#ff5663');circle(x,y,3,white);
      line(x,y,x+21,y-21,'#58befe',4);line(x+14,y-14,x+14,y-22,'#58befe',4);
      line(x+14,y-14,x+22,y-14,'#58befe',4);
    }
  }

  const divider=636,mid=divider/2;
  if(previous) {
    c.save();c.translate(mid-151,34);
    for(let i=0;i<2;i++){
      c.rotate(Math.PI);c.lineWidth=3.5;c.strokeStyle=blue;
      c.beginPath();c.arc(0,0,14,0.12,2.65);c.stroke();
      line(-12,7,-13,16,blue,3.5);line(-12,7,-2,10,blue,3.5);
    }
    c.restore();
    text('VALUE UPDATE',mid+21,34,32,white,410);
    const left=previous+' → ',size=Math.min(58,584/measure(left+value,58)*58);
    const startX=mid-measure(left+value,size)/2;
    text(left,startX,88,size,soft,measure(left,size)+1,'left');
    text(value,startX+measure(left,size),88,size,lime,measure(value,size)+1,'left');
  } else if(value) {
    if(title) text(title,mid,27,30,soft,600);
    text(value,mid,title?81:49,title?82:102,lime,584);
  } else text(title,mid,header/2,43,white,585);
  line(divider,16,divider,header-16,soft,3);
  const right=(width+divider)/2;
  text(value?'EV '+value:'Alert',right,header/2-24,40,value?green:soft,444);
  text(alert.stamp,right,header/2+23,29,soft,449);
  line(22,header,width-22,header);
  let y=header+31;
  icon('ball',y);
  for(const name of teams){text(name,108,y,40,white,982,'left');y+=50;}
  icon('clock',y);text(start,108,y,33,soft,980,'left');y+=50;
  icon('pick',y);
  for(const name of pick){text(name,108,y,42,white,982,'left');y+=50;}
  for(const note of notes){text(note,108,y-4,28,soft,980,'left');y+=39;}
  y=header+infoHeight;
  if (columns.length) {
    line(22,y,width-22,y);
    const span=(width-40)/columns.length;
    columns.forEach((col,i)=>{
      const x=20+span*(i+0.5);
      if(i) line(x-span/2,y+20,x-span/2,y+priceHeight-20);
      text(col.label,x,y+34,32,tones[col.tone],span-24);
      text(col.value,x,y+88,59,white,span-26);
      text(col.sub,x,y+140,33,col.tone==='fair'?soft:white,span-30);
    });
    y+=priceHeight;line(22,y,width-22,y);
  }
  if(history.length) {
    y+=17;
    const left=22,w=width-44;
    c.fillStyle='#111d29';c.beginPath();c.roundRect(left,y,w,51,[12,12,0,0]);c.fill();
    text('FD History',52,y+26,31,'#73d7fe',400,'left');
    text('Line',609,y+26,31);text(oddsHeading,925,y+26,31,white,308);
    y+=51;
    for(const h of history) {
      line(left,y,width-left,y,'#39485a',1.5);
      if(h.current) {
        c.fillStyle='#1d3041';c.beginPath();c.roundRect(left+2,y+1,w-4,52,8);c.fill();
      }
      text(h.time+(h.label?' · '+h.label:''),52,y+27,30,white,452,'left');
      text(h.line,609,y+27,32,white,158);
      if(h.delta) text(h.delta>0?'↑':'↓',677,y+27,38,h.delta>0?green:red,54);
      text(h.odds,925,y+27,32,white,300);
      y+=54;
    }
  }
  return canvas.encode('jpeg',90);
}
