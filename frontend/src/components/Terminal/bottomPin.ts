/** Whether a view that follows its last row was scrolled away from it by the
 *  reader. The distance to the end can't say: a phone's keyboard, a taller input
 *  box, a rotation or a font that loads late opens a gap with nobody scrolling.
 *  A view still where it was last at its end hasn't been moved. */
export class BottomPin{
  private at=-1
  constructor(private readonly el:HTMLElement){
    el.addEventListener('scroll',()=>{
      if(this.gap<=2)this.at=el.scrollTop
      else if(el.scrollTop!==this.at)this.at=-1
    },{passive:true})
  }
  private get gap(){return this.el.scrollHeight-this.el.clientHeight-this.el.scrollTop}
  get left(){return this.gap>2&&this.el.scrollTop!==this.at}
  bottom(){this.el.scrollTop=this.el.scrollHeight;this.at=this.el.scrollTop}
}
