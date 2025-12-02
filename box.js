//let mic;
class Box {
  constructor(x,y,z,angle,scl,speed) {
    this.pos = createVector(x,y,z)
    this.baseX = x;         // store original x
    this.baseY = y;         // store original y
    this.baseZ = z;         // store original z
    this.angle = angle;
    this.scl = scl;
    this.speed = speed;
    this.amplify = 0; // per-box mic amplitude (updated from sketch)
    // direction based on position so boxes move outward/inward relative to center
    this.dir = atan2(y, x) + random(-0.2, 0.2);
    this.offsetPhase = random(TWO_PI);
    //mic = new p5.AudioIn();
    //mic.start();
  }
  
  update() {
    // tune these to control how volume moves boxes on x/y/z and speed
    const spreadFactor = 0.5;   // how much amplify moves boxes on x/y
    const yAmpFactor = 0.00;     // additional vertical influence from amplify
    const yWaveFactor = 0.0;     // existing small sine-wave on y
    const speedAmpFactor = 0.0005; // how much amplify affects angular speed

    // determine global wave-height scale (set in sketch.js). default 1
    const waveScale = (typeof waveHeightScale !== 'undefined') ? waveHeightScale : 1;

    // radial spread on x/y using per-box direction + a small time-varying term
    const offset = this.amplify * spreadFactor;
    this.pos.x = this.baseX + cos(this.dir + this.angle * 0.1 + this.offsetPhase) * offset;
    this.pos.y = this.baseY + sin(this.dir + this.angle * 0.1 + this.offsetPhase) * offset
                 + this.amplify * yAmpFactor * waveScale
                 + this.scl * yWaveFactor * waveScale * sin(this.angle * 0.8);

    // z movement: scale wave height in proportion to reduction of cubes
    this.pos.z = this.baseZ + (this.scl * waveScale) * sin(this.angle) + this.amplify * waveScale;

    // angle progression uses instance speed and small audio influence
    this.angle += this.speed + this.amplify * speedAmpFactor;
  }
  
  display() {
    noStroke();
    let r = map(sin(this.angle+3),-1,1,100,255);
    let g = map(sin(this.angle+2),-1,1,100,255);
    let b = map(sin(this.angle+4),-1,1,100,255);
    fill(r,g,b);
    
    push();
    translate(this.pos.x, this.pos.y, this.pos.z);
    box(size);
    pop();
  }
  
}