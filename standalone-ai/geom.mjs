// Pure JS geometry, math, and collider helpers matching shared/utils/{v2,math,coldet,collider,util}.ts

export const v2 = {
    create(x, y) {
        return { x, y: y !== undefined ? y : x };
    },
    copy(vec) {
        return { x: vec.x, y: vec.y };
    },
    set(a, b) {
        a.x = b.x;
        a.y = b.y;
    },
    add(a, b) {
        return { x: a.x + b.x, y: a.y + b.y };
    },
    sub(a, b) {
        return { x: a.x - b.x, y: a.y - b.y };
    },
    mul(a, s) {
        return { x: a.x * s, y: a.y * s };
    },
    div(a, s) {
        return { x: a.x / s, y: a.y / s };
    },
    neg(a) {
        return { x: -a.x, y: -a.y };
    },
    eq(a, b, eps = 0.0001) {
        return Math.abs(a.x - b.x) <= eps && Math.abs(a.y - b.y) <= eps;
    },
    lengthSqr(a) {
        return a.x * a.x + a.y * a.y;
    },
    length(a) {
        return Math.sqrt(a.x * a.x + a.y * a.y);
    },
    distance(a, b) {
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        return Math.sqrt(dx * dx + dy * dy);
    },
    normalize(a) {
        const eps = 0.000001;
        const len = Math.sqrt(a.x * a.x + a.y * a.y);
        return {
            x: len > eps ? a.x / len : a.x,
            y: len > eps ? a.y / len : a.y,
        };
    },
    normalizeSafe(a, fallback = { x: 1.0, y: 0.0 }) {
        const eps = 0.000001;
        const len = Math.sqrt(a.x * a.x + a.y * a.y);
        return {
            x: len > eps ? a.x / len : fallback.x,
            y: len > eps ? a.y / len : fallback.y,
        };
    },
    dot(a, b) {
        return a.x * b.x + a.y * b.y;
    },
    perp(a) {
        return { x: -a.y, y: a.x };
    },
    rotate(a, rad) {
        const cosr = Math.cos(rad);
        const sinr = Math.sin(rad);
        return {
            x: a.x * cosr - a.y * sinr,
            y: a.x * sinr + a.y * cosr,
        };
    },
};

export const math = {
    clamp(a, min, max) {
        return a < max ? (a > min ? a : min) : max;
    },
    min(a, b) {
        return a < b ? a : b;
    },
    max(a, b) {
        return a > b ? a : b;
    },
    lerp(t, a, b) {
        return a * (1.0 - t) + b * t;
    },
    delerp(t, a, b) {
        return math.clamp((t - a) / (b - a), 0.0, 1.0);
    },
    remap(v, a, b, x, y) {
        const t = math.delerp(v, a, b);
        return math.lerp(t, x, y);
    },
    fmod(x, y) {
        return x - Math.floor(x / y) * y;
    },
    oriToRad(ori) {
        return (ori % 4) * 0.5 * Math.PI;
    },
    radToOri(rad) {
        return Math.floor(
            math.fmod(rad + Math.PI * 0.25, Math.PI * 2.0) / (Math.PI * 0.5),
        );
    },
    deg2rad(deg) {
        return (deg * Math.PI) / 180.0;
    },
    rad2deg(rad) {
        return (rad * 180.0) / Math.PI;
    },
};

export function sameLayer(a, b) {
    return (a & 0x1) === (b & 0x1) || ((a & 0x2) !== 0 && (b & 0x2) !== 0);
}

export const coldet = {
    circleToAabb(pos, rad) {
        return {
            type: 1,
            min: { x: pos.x - rad, y: pos.y - rad },
            max: { x: pos.x + rad, y: pos.y + rad },
        };
    },
    aabbToCircle(min, max) {
        const ex = (max.x - min.x) * 0.5;
        const ey = (max.y - min.y) * 0.5;
        return {
            type: 0,
            pos: { x: min.x + ex, y: min.y + ey },
            rad: Math.sqrt(ex * ex + ey * ey),
        };
    },
    boundingAabb(aabbs) {
        const min = { x: Number.MAX_VALUE, y: Number.MAX_VALUE };
        const max = { x: -Number.MAX_VALUE, y: -Number.MAX_VALUE };
        for (let i = 0; i < aabbs.length; i++) {
            const x = aabbs[i];
            if (x.min.x < min.x) min.x = x.min.x;
            if (x.min.y < min.y) min.y = x.min.y;
            if (x.max.x > max.x) max.x = x.max.x;
            if (x.max.y > max.y) max.y = x.max.y;
        }
        return { min, max };
    },
    splitAabb(aabb, axis) {
        const ex = (aabb.max.x - aabb.min.x) * 0.5;
        const ey = (aabb.max.y - aabb.min.y) * 0.5;
        const cx = aabb.min.x + ex;
        const cy = aabb.min.y + ey;
        const left = { min: v2.copy(aabb.min), max: v2.copy(aabb.max) };
        const right = { min: v2.copy(aabb.min), max: v2.copy(aabb.max) };
        if (Math.abs(axis.y) > Math.abs(axis.x)) {
            left.max = v2.create(aabb.max.x, cy);
            right.min = v2.create(aabb.min.x, cy);
        } else {
            left.max = v2.create(cx, aabb.max.y);
            right.min = v2.create(cx, aabb.min.y);
        }
        const dir = v2.sub(aabb.max, aabb.min);
        return v2.dot(dir, axis) > 0.0 ? [right, left] : [left, right];
    },
    testPointAabb(pos, min, max) {
        return pos.x >= min.x && pos.y >= min.y && pos.x <= max.x && pos.y <= max.y;
    },
    testCircleAabb(pos, rad, min, max) {
        const cx = math.clamp(pos.x, min.x, max.x);
        const cy = math.clamp(pos.y, min.y, max.y);
        const dx = pos.x - cx;
        const dy = pos.y - cy;
        return (
            dx * dx + dy * dy < rad * rad ||
            (pos.x >= min.x && pos.x <= max.x && pos.y >= min.y && pos.y <= max.y)
        );
    },
    testCircleCircle(pos0, rad0, pos1, rad1) {
        const rad = rad0 + rad1;
        const dx = pos1.x - pos0.x;
        const dy = pos1.y - pos0.y;
        return dx * dx + dy * dy < rad * rad;
    },
    testAabbAabb(min0, max0, min1, max1) {
        return min0.x < max1.x && min0.y < max1.y && min1.x < max0.x && min1.y < max0.y;
    },
    intersectSegmentCircle(s0, s1, pos, rad) {
        let d = v2.sub(s1, s0);
        const len = math.max(v2.length(d), 0.000001);
        d = v2.div(d, len);
        const m = v2.sub(s0, pos);
        const b = v2.dot(m, d);
        const c = v2.dot(m, m) - rad * rad;
        if (c > 0.0 && b > 0.0) return null;
        const discSq = b * b - c;
        if (discSq < 0.0) return null;
        const disc = Math.sqrt(discSq);
        let t = -b - disc;
        if (t < 0.0) t = -b + disc;
        if (t <= len) {
            const point = v2.add(s0, v2.mul(d, t));
            return { point, normal: v2.normalize(v2.sub(point, pos)) };
        }
        return null;
    },
    intersectSegmentAabb(s0, s1, min, max) {
        let tmin = 0;
        let tmax = Number.MAX_VALUE;
        const eps = 0.00001;
        const r = s0;
        let d = v2.sub(s1, s0);
        const dist = v2.length(d);
        d = dist > eps ? v2.div(d, dist) : v2.create(1.0, 0.0);

        let absDx = Math.abs(d.x);
        let absDy = Math.abs(d.y);
        if (absDx < eps) {
            d.x = eps * 2.0;
            absDx = d.x;
        }
        if (absDy < eps) {
            d.y = eps * 2.0;
            absDy = d.y;
        }
        if (absDx > eps) {
            const tx1 = (min.x - r.x) / d.x;
            const tx2 = (max.x - r.x) / d.x;
            tmin = math.max(tmin, math.min(tx1, tx2));
            tmax = math.min(tmax, math.max(tx1, tx2));
            if (tmin > tmax) return null;
        }
        if (absDy > eps) {
            const ty1 = (min.y - r.y) / d.y;
            const ty2 = (max.y - r.y) / d.y;
            tmin = math.max(tmin, math.min(ty1, ty2));
            tmax = math.min(tmax, math.max(ty1, ty2));
            if (tmin > tmax) return null;
        }
        if (tmin > dist) return null;
        const p = v2.add(s0, v2.mul(d, tmin));
        const c = v2.add(min, v2.mul(v2.sub(max, min), 0.5));
        const p0 = v2.sub(p, c);
        const d0 = v2.mul(v2.sub(min, max), 0.5);
        const x = (p0.x / Math.abs(d0.x)) * 1.001;
        const y = (p0.y / Math.abs(d0.y)) * 1.001;
        const n = v2.normalizeSafe(
            v2.create(
                x < 0.0 ? Math.ceil(x) : Math.floor(x),
                y < 0.0 ? Math.ceil(y) : Math.floor(y),
            ),
            v2.create(1.0, 0.0),
        );
        return { point: p, normal: n };
    },
};

export const collider = {
    Type: {
        Circle: 0,
        Aabb: 1,
    },
    createCircle(pos, rad) {
        return { type: 0, pos: v2.copy(pos), rad };
    },
    createAabb(min, max) {
        return { type: 1, min: v2.copy(min), max: v2.copy(max) };
    },
    createAabbExtents(pos, extent) {
        return collider.createAabb(v2.sub(pos, extent), v2.add(pos, extent));
    },
    toAabb(c) {
        if (c.type === 1) return collider.createAabb(c.min, c.max);
        return coldet.circleToAabb(c.pos, c.rad);
    },
    copy(c) {
        return c.type === 0
            ? collider.createCircle(c.pos, c.rad)
            : collider.createAabb(c.min, c.max);
    },
    transform(col, pos, rot, scale) {
        if (col.type === 1) {
            const ex = (col.max.x - col.min.x) * 0.5;
            const ey = (col.max.y - col.min.y) * 0.5;
            const cx = col.min.x + ex;
            const cy = col.min.y + ey;
            const pts = [
                { x: cx - ex, y: cy - ey },
                { x: cx - ex, y: cy + ey },
                { x: cx + ex, y: cy - ey },
                { x: cx + ex, y: cy + ey },
            ];
            const min = { x: Number.MAX_VALUE, y: Number.MAX_VALUE };
            const max = { x: -Number.MAX_VALUE, y: -Number.MAX_VALUE };
            const cosr = Math.cos(rot);
            const sinr = Math.sin(rot);
            for (let i = 0; i < 4; i++) {
                const sx = pts[i].x * scale;
                const sy = pts[i].y * scale;
                const px = sx * cosr - sy * sinr + pos.x;
                const py = sx * sinr + sy * cosr + pos.y;
                if (px < min.x) min.x = px;
                if (py < min.y) min.y = py;
                if (px > max.x) max.x = px;
                if (py > max.y) max.y = py;
            }
            return { type: 1, min, max };
        }
        const sx = col.pos.x * scale;
        const sy = col.pos.y * scale;
        const cosr = Math.cos(rot);
        const sinr = Math.sin(rot);
        return {
            type: 0,
            pos: {
                x: sx * cosr - sy * sinr + pos.x,
                y: sx * sinr + sy * cosr + pos.y,
            },
            rad: col.rad * scale,
        };
    },
    intersectSegment(col, a, b) {
        if (col.type === 1) return coldet.intersectSegmentAabb(a, b, col.min, col.max);
        return coldet.intersectSegmentCircle(a, b, col.pos, col.rad);
    },
};
