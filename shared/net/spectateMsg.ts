import type { AbstractMsg, BitStream } from "./net.ts";

export enum SpectateAction {
    None,
    Begin,
    Next,
    Prev,
    SelectPlayer,
}

export class SpectateMsg implements AbstractMsg {
    action: SpectateAction = SpectateAction.None;
    targetId = 0;

    serialize(s: BitStream) {
        s.writeUint8(this.action);
        if (this.action === SpectateAction.SelectPlayer) {
            s.writeUint16(this.targetId);
        }
    }

    deserialize(s: BitStream) {
        this.action = s.readUint8();
        if (this.action === SpectateAction.SelectPlayer) {
            this.targetId = s.readUint16();
        }
    }
}
