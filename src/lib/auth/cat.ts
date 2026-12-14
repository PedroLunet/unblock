/**
 * Geometry and motion for the cat that lives inside the GitHub sign-in button.
 *
 * The cat is drawn in a 24 × 24 box that matches the GitHub mark. A pose is a
 * plain object of numbers; the renderer turns it into SVG paths. Keeping the
 * maths here (and out of the component) makes the animation testable and the
 * SVG markup easy to read.
 */

export interface Pose {
	x: number;
	y: number;
	lean: number;
	hx: number;
	hy: number;
	tilt: number;
	yaw: number;
	pitch: number;
	ear: number;
	eye: number;
	a1: number;
	c1: number;
	n1: number;
	a2: number;
	c2: number;
	n2: number;
	a3: number;
	c3: number;
	n3: number;
	a4: number;
	c4: number;
	n4: number;
	ts: number;
	tl: number;
	t0: number;
	t1: number;
	tw: number;
	clip: number;
}

export interface EyeGeometry {
	cx: number;
	cy: number;
	rx: number;
	ry: number;
	turn: number;
}

export interface CatGeometry {
	body: string;
	legs: string;
	tail: string;
	head: string;
	eyes: [EyeGeometry, EyeGeometry];
	clip: number;
}

export interface CatStep {
	x: number;
	pose: Pose;
	done: boolean;
	busy: boolean;
}

export interface GroundOverrides extends Partial<Pose> {
	/** Lift off the button floor, in cat units. */
	up?: number;
	/** Where the tail starts and ends, in radians from the body. */
	back0?: number;
	back1?: number;
}

export const GITHUB_MARK =
	'M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.34-3.37-1.34-.46-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.6.07-.6 1 .07 1.53 1.03 1.53 1.03.9 1.52 2.34 1.08 2.91.83.09-.65.35-1.09.63-1.34-2.22-.25-4.56-1.11-4.56-4.94 0-1.09.39-1.98 1.03-2.68-.1-.25-.45-1.27.1-2.64 0 0 .84-.27 2.75 1.02a9.6 9.6 0 0 1 5 0c1.91-1.29 2.75-1.02 2.75-1.02.55 1.37.2 2.39.1 2.64.64.7 1.03 1.59 1.03 2.68 0 3.84-2.34 4.68-4.57 4.93.36.31.68.92.68 1.85v2.74c0 .27.18.58.69.48A10 10 0 0 0 12 2Z';

/** The GitHub mark's disc, used to clip the running cat to the button. */
export const VIEW = { x: 12, y: 12, r: 10 } as const;

/** Leg thickness in cat units. The ground outline is drawn wider on top. */
export const LEG_WIDTH = 1.2425;

const TAU = Math.PI * 2;

export const REST_POSE: Pose = {
	x: 12.005,
	y: 18.26,
	lean: 0,
	hx: -0.005,
	hy: -6.66,
	tilt: 0,
	yaw: 0,
	pitch: 0,
	ear: 0,
	eye: 0,
	a1: 0,
	c1: 0,
	n1: 0.92,
	a2: 0,
	c2: 0,
	n2: 0.92,
	a3: 0,
	c3: 0,
	n3: 0.92,
	a4: 0,
	c4: 0,
	n4: 0.92,
	ts: 1,
	tl: 5.75,
	t0: Math.PI - 0.1,
	t1: Math.PI + 1.02,
	tw: 0,
	clip: 0
};

/** The head silhouette, as x/y pairs around the centre of the mark. */
const HEAD_OUTLINE = [
	10.18, 16.42, 7.96, 16.17, 5.62, 15.31, 5.62, 11.48, 5.62, 10.39, 6.01, 9.5, 6.65, 8.8, 6.55,
	8.55, 6.2, 7.53, 6.75, 6.16, 6.75, 6.16, 7.59, 5.89, 9.5, 7.18, 11.137, 6.7385, 12.863, 6.7385,
	14.5, 7.18, 16.41, 5.89, 17.25, 6.16, 17.25, 6.16, 17.8, 7.53, 17.45, 8.55, 17.35, 8.8, 17.99,
	9.5, 18.38, 10.39, 18.38, 11.48, 18.38, 15.32, 16.04, 16.16, 13.81, 16.41, 13.1, 17, 10.9, 17,
	10.18, 16.42
];

const POSE_KEYS = Object.keys(REST_POSE) as (keyof Pose)[];

const WALK_LEGS: Pick<
	Pose,
	'a1' | 'c1' | 'n1' | 'a2' | 'c2' | 'n2' | 'a3' | 'c3' | 'n3' | 'a4' | 'c4' | 'n4'
> = {
	a1: -0.1,
	c1: -1,
	n1: 1,
	a2: -0.035,
	c2: -0.55,
	n2: 1,
	a3: 0.035,
	c3: 0.55,
	n3: 1,
	a4: 0.1,
	c4: 1,
	n4: 1
};

const clamp = (value: number, min = 0, max = 1): number => Math.min(max, Math.max(min, value));

const lerp = (from: number, to: number, t: number): number => from + (to - from) * t;

const smooth = (t: number): number => t * t * (3 - 2 * t);

export const smoothstep = (from: number, to: number, value: number): number =>
	smooth(clamp((value - from) / (to - from)));

const easeOutCubic = (t: number): number => 1 - (1 - t) ** 3;

const progress = (value: number, from: number, to: number): number =>
	clamp((value - from) / (to - from));

const round = (value: number): number => Math.round(value * 100) / 100;

const tailDirection = (direction: number, angle: number): number =>
	direction > 0 ? Math.PI + angle : TAU - angle;

function mixPose(from: Pose, to: Pose, t: number): Pose {
	const pose = { ...from };
	for (const key of POSE_KEYS) pose[key] = lerp(from[key], to[key], t);
	return pose;
}

function headFrame(pose: Pose) {
	const cos = Math.cos(pose.lean);
	const sin = Math.sin(pose.lean);
	return {
		kx: pose.x + pose.hx * cos - pose.hy * sin,
		ky: pose.y + pose.hx * sin + pose.hy * cos,
		roll: pose.tilt + 0.6 * pose.lean,
		cos,
		sin
	};
}

/** Build every SVG path for a pose. */
export function buildCat(pose: Pose): CatGeometry {
	const { kx, ky, roll, cos, sin } = headFrame(pose);
	const point = (x: number, y: number): string =>
		`${round(pose.x + x * cos - y * sin)} ${round(pose.y + x * sin + y * cos)}`;

	const body = `M${round(pose.x - 2.485)} ${round(pose.y)}a2.485 2.485 0 1 0 ${4.97} 0a2.485 2.485 0 1 0 ${-4.97} 0ZM${point(-2.485, 0)}L${point(-2.485, 0.6 + 0.7)}L${point(2.485, 0.6 + 0.7)}L${point(2.485, 0)}Z`;

	const leg = (index: number, angle: number, curl: number, normal: number): string => {
		const offset = (index - 1.5) * LEG_WIDTH;
		let x = pose.x + offset * cos - 0.6 * sin;
		let y = pose.y + offset * sin + 0.6 * cos;
		let path = `M${round(x)} ${round(y)}`;
		const step = (3.6 * normal) / 10;
		for (let i = 0; i < 10; i += 1) {
			const t = (i + 0.5) / 10;
			const a = Math.PI / 2 - angle * (0.55 + 0.45 * t) - 1.45 * curl * smoothstep(0.5, 1, t);
			x += Math.cos(a) * step;
			y += Math.sin(a) * step;
			path += `L${round(x)} ${round(y)}`;
		}
		return path;
	};

	const legs =
		leg(0, pose.a1, pose.c1, pose.n1) +
		leg(1, pose.a2, pose.c2, pose.n2) +
		leg(2, pose.a3, pose.c3, pose.n3) +
		leg(3, pose.a4, pose.c4, pose.n4);

	const tailBase = -1.905 * pose.ts;
	let tx = pose.x + tailBase * cos - 0.3 * sin;
	let ty = pose.y + tailBase * sin + 0.3 * cos;
	let angle = pose.t0;
	const tailLeft: string[] = [];
	const tailRight: string[] = [];
	for (let i = 0; i <= 22; i += 1) {
		const t = i / 22;
		angle =
			pose.t0 + (pose.t1 - pose.t0) * smoothstep(0.12, 0.95, t) + pose.tw * Math.sin(4.4 * t) * t;
		const width = (1.55 - 0.98 * t ** 1.25) / 2;
		const dx = -Math.sin(angle) * width;
		const dy = Math.cos(angle) * width;
		tailLeft.push(`${round(tx + dx)} ${round(ty + dy)}`);
		tailRight.push(`${round(tx - dx)} ${round(ty - dy)}`);
		if (i < 22) {
			tx += (Math.cos(angle) * pose.tl) / 22;
			ty += (Math.sin(angle) * pose.tl) / 22;
		}
	}
	const tail = `M${tailLeft.join('L')}L${round(tx + 0.3 * Math.cos(angle))} ${round(ty + 0.3 * Math.sin(angle))}L${tailRight.reverse().join('L')}Z`;

	let head = '';
	const earsUp = Math.max(0, pose.ear);
	const earsBack = Math.max(0, -pose.ear);
	for (let i = 0; i < HEAD_OUTLINE.length; i += 2) {
		let x = HEAD_OUTLINE[i] - 12;
		let y = HEAD_OUTLINE[i + 1] - 11.6;
		const side = x < 0 ? -1 : 1;
		const earWeight = smoothstep(-2.4, -4.4, y) * smoothstep(2.2, 4.2, Math.abs(x));
		if (earWeight > 0) {
			const earX = 4.7 * side;
			const earAngle = side * earsUp * 0.8;
			const localX = x - earX;
			const localY = (y - -2.6) * (1 + 0.2 * earsBack - 0.12 * earsUp);
			x += (earX + localX * Math.cos(earAngle) - localY * Math.sin(earAngle) - x) * earWeight;
			y += (-2.6 + localX * Math.sin(earAngle) + localY * Math.cos(earAngle) - y) * earWeight;
			x -=
				(0.9 * pose.yaw + (side * pose.yaw > 0 ? side * Math.abs(pose.yaw) * 0.6 : 0)) * earWeight;
			y += 0.45 * pose.pitch * earWeight;
		}
		x += 0.55 * pose.yaw * smoothstep(-0.6, 3.9, y);
		const px = round(kx + x * cos - y * sin);
		const py = round(ky + x * sin + y * cos);
		head += i === 0 ? `M${px} ${py}` : `${i % 6 === 2 ? 'C' : ' '}${px} ${py}`;
	}
	head += 'Z';

	const eyeSize = Math.max(1, pose.eye);
	const absYaw = Math.abs(pose.yaw);
	const eye = (side: -1 | 1): EyeGeometry => {
		const x = 2.65 * side * (1 - 0.16 * absYaw) + 1.9 * pose.yaw;
		const y = 1.5 + 0.9 * pose.pitch;
		return {
			cx: round(kx + x * cos - y * sin),
			cy: round(ky + x * sin + y * cos),
			rx: round(
				0.98 *
					(0.9 + 0.1 * eyeSize) *
					(side * pose.yaw > 0 ? 1 - 0.3 * absYaw : 1) *
					(pose.eye > 0.02 ? 1 : 0)
			),
			ry: round(1.4 * Math.min(pose.eye, 1) * (0.75 + 0.25 * eyeSize)),
			turn: round((180 * roll) / Math.PI)
		};
	};

	return {
		body,
		legs,
		tail,
		head,
		eyes: [eye(-1), eye(1)],
		clip: Math.round(pose.clip)
	};
}

function legCycle(
	gait: number,
	direction: number,
	swing: number,
	lift: number
): Pick<Pose, 'a1' | 'c1' | 'n1' | 'a2' | 'c2' | 'n2' | 'a3' | 'c3' | 'n3' | 'a4' | 'c4' | 'n4'> {
	const sample = (offset: number): [number, number, number] => {
		const phase = (gait + offset) * TAU;
		const wave = Math.sin(phase);
		return [
			direction * (0.08 + swing * wave),
			-direction * (0.4 - 0.45 * wave),
			1 - lift * Math.max(0, Math.cos(phase))
		];
	};
	const [a1, c1, n1] = sample(0);
	const [a2, c2, n2] = sample(0.5);
	const [a3, c3, n3] = sample(0.25);
	const [a4, c4, n4] = sample(0.75);
	return { a1, c1, n1, a2, c2, n2, a3, c3, n3, a4, c4, n4 };
}

function groundPose(x: number, direction: number, overrides: GroundOverrides = {}): Pose {
	const { up = 0, back0 = 1.1, back1 = 1.9, ...pose } = overrides;
	return {
		...REST_POSE,
		...WALK_LEGS,
		x,
		y: REST_POSE.y - up,
		eye: 1,
		ts: direction,
		tl: 6.6,
		t0: tailDirection(direction, back0),
		t1: tailDirection(direction, back1),
		clip: 2,
		...pose
	};
}

function idleWalk(
	x: number,
	direction: number,
	gait: number,
	overrides: GroundOverrides = {}
): Pose {
	const bob = Math.cos(gait * TAU * 2);
	return groundPose(x, direction, {
		...legCycle(gait, direction, 0.45, 0.22),
		up: 0.12 + 0.14 * bob,
		lean: 0.1 * direction,
		yaw: 0.6 * direction,
		ear: -0.5,
		back0: -0.05,
		back1: 1.15 + 0.2 * Math.sin(gait * TAU),
		tl: 6.1,
		tw: 0.15 * direction * Math.sin(gait * TAU),
		...overrides
	});
}

/** The pose while the cat is still in the mark, watching the pointer. */
export function watchPose(
	yaw: number,
	pitch: number,
	eye: number,
	alert: number,
	time: number
): Pose {
	const jitter = 0.13 * alert * Math.sin(58 * time);
	return {
		...REST_POSE,
		yaw,
		pitch,
		eye: eye * (1 + 0.3 * alert),
		ear: lerp(-0.8, 0.6, alert) * eye,
		hx: REST_POSE.hx + 0.55 * yaw + jitter,
		hy: REST_POSE.hy - 0.25 * eye + 0.4 * alert + 0.15 * pitch,
		tilt: 0.07 * yaw,
		lean: -(0.03 * yaw) * alert,
		t1: REST_POSE.t1 + eye * (0.1 + 0.12 * Math.sin(11 * time)) - 0.5 * alert,
		tw: 0.4 * alert * Math.sin(40 * time)
	};
}

/** The crouch, leap and run that carry the cat off the button. */
export function leap(
	elapsed: number,
	direction: number,
	from: Pose,
	startX: number,
	offscreenX: number
): CatStep {
	const flipped = from.clip < 1;
	const targetX = startX + direction * (flipped ? 16.6 : 3);
	const crouch: Pose = {
		...from,
		y: from.y + 0.5,
		hy: from.hy + 0.7,
		ear: 0.9,
		eye: 1.5,
		n1: 0.8,
		n2: 0.8,
		n3: 0.8,
		n4: 0.8
	};
	const launch: Pose = {
		...REST_POSE,
		x: startX + direction * (flipped ? 14.5 : 0.8),
		y: REST_POSE.y - (flipped ? 13.5 : 5.5),
		lean: 0.06 * direction,
		hy: REST_POSE.hy - 0.55,
		yaw: -(0.7 * direction),
		pitch: 0.15,
		tilt: 0.1 * direction,
		ear: -1,
		eye: 1.5,
		a1: -0.85,
		c1: 0.25,
		n1: 1.1,
		a2: -0.3,
		c2: 0.1,
		n2: 1.14,
		a3: 0.3,
		c3: -0.1,
		n3: 1.14,
		a4: 0.85,
		c4: -0.25,
		n4: 1.1,
		ts: direction,
		tl: 7,
		t0: tailDirection(direction, 0.95),
		t1: tailDirection(direction, 1.05),
		tw: 0,
		clip: 2
	};
	const landing = groundPose(targetX, direction, {
		up: -0.75,
		lean: 0.2 * direction,
		hy: REST_POSE.hy + 0.7,
		yaw: 0.4 * direction,
		ear: 0.3,
		eye: 1.45,
		a1: -0.6,
		c1: -0.9,
		n1: 0.8,
		a2: -0.25,
		c2: -0.6,
		n2: 0.8,
		a3: 0.25,
		c3: 0.6,
		n3: 0.8,
		a4: 0.6,
		c4: 0.9,
		n4: 0.8,
		back0: 1.3,
		back1: 1.5
	});

	if (elapsed < 0.07) {
		return {
			x: startX,
			done: false,
			busy: false,
			pose: mixPose(from, crouch, easeOutCubic(elapsed / 0.07))
		};
	}
	if (elapsed < 0.21) {
		const t = progress(elapsed, 0.07, 0.21);
		return {
			x: startX,
			done: false,
			busy: false,
			pose: {
				...mixPose(crouch, launch, easeOutCubic(t)),
				x: lerp(crouch.x, launch.x, smooth(t)),
				clip: 2
			}
		};
	}
	if (elapsed < 0.36) {
		const t = progress(elapsed, 0.21, 0.36);
		const wobble = 0.17 * Math.sin(190 * elapsed);
		return {
			x: startX,
			done: false,
			busy: false,
			pose: {
				...launch,
				x: launch.x + (targetX - launch.x) * 0.35 * t,
				y: launch.y - 0.55 * Math.sin(t * Math.PI),
				hx: launch.hx + wobble,
				t1: launch.t1 + 0.5 * wobble
			}
		};
	}
	if (elapsed < 0.48) {
		const t = progress(elapsed, 0.36, 0.48);
		return {
			x: startX,
			done: false,
			busy: false,
			pose: {
				...mixPose({ ...launch, x: launch.x + (targetX - launch.x) * 0.35 }, landing, t * t),
				clip: 2
			}
		};
	}

	const p = elapsed - 0.48;
	const run = Math.max(0, p - 0.14);
	const runX =
		targetX + direction * (8 * Math.min(p, 0.14) + 235 * (run - 0.1 * (1 - Math.exp(-run / 0.1))));
	const gait = 13 * Math.min(p, 0.14) + 8 * run;
	const bob = Math.sin(gait * TAU * 2);
	const runPose = groundPose(runX, direction, {
		...legCycle(gait, direction, 0.8, 0.3),
		up: 0.35 + 0.3 * Math.abs(bob),
		lean: 0.36 * direction,
		hy: REST_POSE.hy + 0.35,
		tilt: -(0.08 * direction),
		yaw: 0.8 * direction,
		ear: 0.65,
		eye: 1.3,
		back0: 0.5,
		back1: 0.05 + 0.2 * bob,
		tw: 0.35 * direction * Math.cos(gait * TAU),
		tl: 7
	});
	const blend = progress(elapsed, 0.48, 0.55);
	return {
		x: runX,
		done: direction > 0 ? runX > offscreenX : runX < offscreenX,
		busy: false,
		pose: blend < 1 ? mixPose(landing, runPose, blend) : runPose
	};
}

/** The trot home from the edge of the button back into the mark. */
export function returnHome(elapsed: number, direction: number, offscreenX: number): CatStep {
	const reverse = -direction;
	const start = offscreenX + 9 * direction;
	const approach = offscreenX + 1.9 * reverse;
	const markX = REST_POSE.x;
	const nearMark = markX + 16.6 * direction;
	const runDuration = clamp(Math.abs(nearMark - approach) / 85, 0.8, 1.7);

	if (elapsed < 0.82) {
		const x = lerp(start, approach, easeOutCubic(progress(elapsed, 0, 0.32)));
		const alert = progress(elapsed, 0.32, 0.82);
		return {
			x,
			done: false,
			busy: false,
			pose: idleWalk(x, reverse, ((x - start) / 4.4) * reverse, {
				lean: 0.42 * reverse * smoothstep(start, approach, x) + 0.1 * reverse,
				tilt: 0.05 * reverse,
				yaw: reverse * lerp(0.8, -0.35, smoothstep(0.4, 0.62, alert)),
				pitch: -0.1,
				ear: -0.9,
				eye: 1.15,
				up: 0
			})
		};
	}

	const g = elapsed - 0.82;
	if (g < runDuration) {
		const x = lerp(approach, nearMark, smooth(g / runDuration));
		return {
			x,
			done: false,
			busy: false,
			pose: idleWalk(x, reverse, ((x - start) / 4.4) * reverse)
		};
	}

	const afterRun = g - runDuration;
	const runningPose = idleWalk(nearMark, reverse, ((nearMark - start) / 4.4) * reverse);
	const stoppingPose = groundPose(nearMark, reverse, {
		up: -0.8,
		lean: 0.16 * reverse,
		hy: REST_POSE.hy + 0.6,
		yaw: 0.6 * reverse,
		pitch: -0.25,
		ear: -0.7,
		a1: -0.5,
		c1: -0.9,
		n1: 0.8,
		a2: -0.2,
		c2: -0.6,
		n2: 0.8,
		a3: 0.2,
		c3: 0.6,
		n3: 0.8,
		a4: 0.5,
		c4: 0.9,
		n4: 0.8,
		back0: 0.2,
		back1: 0.9
	});
	if (afterRun < 0.11) {
		return {
			x: nearMark,
			done: false,
			busy: true,
			pose: mixPose(runningPose, stoppingPose, easeOutCubic(afterRun / 0.11))
		};
	}

	const settle: Pose = {
		...REST_POSE,
		eye: 1,
		yaw: 0.35 * reverse,
		ear: -0.4,
		n1: 0.7,
		n2: 0.7,
		n3: 0.7,
		n4: 0.7,
		clip: 2
	};
	if (afterRun < 0.43) {
		const t = progress(afterRun, 0.11, 0.43);
		const blended = mixPose(stoppingPose, settle, smooth(t));
		const x = lerp(nearMark, REST_POSE.x, smooth(t));
		return {
			x,
			done: false,
			busy: true,
			pose: { ...blended, x, y: blended.y - 8.5 * Math.sin(Math.PI * t ** 0.85) }
		};
	}

	const settleElapsed = afterRun - 0.43;
	const bounce = 0.55 * Math.exp(-settleElapsed / 0.08) * Math.cos(27 * settleElapsed);
	const earBlend = smoothstep(0.42, 0.56, settleElapsed);
	return {
		x: REST_POSE.x,
		done: settleElapsed > 0.62,
		busy: true,
		pose: {
			...REST_POSE,
			y: REST_POSE.y + 0.3 * bounce,
			hy: REST_POSE.hy + bounce,
			yaw: 0.35 * reverse * (1 - smoothstep(0.2, 0.4, settleElapsed)),
			ear: -0.4 * (1 - earBlend),
			eye: 1 - earBlend,
			t1: REST_POSE.t1 + 0.45 * Math.exp(-settleElapsed / 0.12) * Math.cos(30 * settleElapsed),
			clip: 0
		}
	};
}
