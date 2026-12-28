import { createCanvas } from '@napi-rs/canvas';

// Native, local rendering: no browser, remote fonts or external image service.
export function renderValueCard({value,change,game,player,alert,start,fairLabel,fair,tipico,down}) {
  const w=940, h=change?454:406;
  const canvas=createCanvas(w,h), c=canvas.getContext('2d');
  const green='#3bdf8d', bright='#f8fafc', soft='#c6cdd6', accent=down?'#ff9b80':green;
  c.fillStyle='#181b20'; c.fillRect(0,0,w,h);
  function text(s,x,y,size,color=bright,bold=false,max=w-x-30) {
    c.font=(bold?'bold ':'')+size+'px "DejaVu Sans", sans-serif';
    c.fillStyle=color; c.fillText(s,x,y,max);
  }
  function circle(x,y,r,color,fill=true) {
    c.beginPath();c.arc(x,y,r,0,Math.PI*2);
    if(fill){c.fillStyle=color;c.fill();}
    else{c.strokeStyle=color;c.lineWidth=3;c.stroke();}
  }
  function line(x,y,a,b,color) {
    c.strokeStyle=color;c.lineWidth=3;c.beginPath();c.moveTo(x,y);c.lineTo(a,b);c.stroke();
  }
  // Keep the observation time above the divider, separate from game start.
  c.save();
  c.textAlign='right';
  const top=change?24:0;
  text('Alert · '+alert.date,w-34,top+34,23,soft,false,320);
  text(alert.time,w-34,top+71,32,bright,true,320);
  c.restore();
  const headlineWidth=w-87-370;
  if (change) {
    // Use a drawn refresh icon even on systems without emoji fonts.
    c.save();c.translate(49,43);
    for (let i=0;i<2;i++){
      c.rotate(Math.PI);c.lineWidth=4;c.strokeStyle='#86c1ff';
      c.beginPath();c.arc(0,0,16,0.08,2.65);c.stroke();
      line(-15,9,-16,20,'#86c1ff');line(-15,9,-4,11,'#86c1ff');
    }
    c.restore();
    text('VALUE UPDATE',87,58,36,bright,true,headlineWidth);
    text(change,87,111,42,accent,true,headlineWidth);
    c.translate(0,48);
  } else {
    circle(49,50,18,green);
    text(value+' VALUE',87,66,48,green,true,headlineWidth);
  }
  line(32,93,w-32,93,'#30363d');
  circle(49,137,17,'#ff984c');
  line(32,137,66,137,'#663c26');line(49,120,49,154,'#663c26');
  for (const n of [-1,1]) {
    c.beginPath();c.moveTo(49+12*n,125);c.quadraticCurveTo(49+4*n,137,49+12*n,149);c.stroke();
  }
  text(game,87,148,30,bright,true);
  circle(49,192,15,soft,false);
  line(49,192,49,181,soft);line(49,192,57,196,soft);
  text('Game start · '+start,87,202,28,soft);
  circle(49,248,16,'#fb657e');circle(49,248,11,bright);circle(49,248,6,'#fb657e');
  line(49,248,66,231,'#93c5fd');
  text(player,87,259,31,bright,true);
  line(32,293,w-32,293,'#30363d');
  text(fairLabel,34,335,24,soft,false,480);
  text(fair,34,378,35,bright,true);
  text('Tipico Odds',550,335,24,soft);
  text(tipico,550,378,35,bright,true);
  return canvas.encode('jpeg',88);
}
