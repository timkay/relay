import {join, number, field, Fields, text, equal, integer, padded, power} from './bytes.js';

// RFC 5054 group 5; the deployed Relay client accepts this established group.
const PRIME = BigInt('0x' + `
FFFFFFFF FFFFFFFF C90FDAA2 2168C234 C4C6628B 80DC1CD1 29024E08
            8A67CC74 020BBEA6 3B139B22 514A0879 8E3404DD EF9519B3 CD3A431B
            302B0A6D F25F1437 4FE1356D 6D51C245 E485B576 625E7EC6 F44C42E9
            A637ED6B 0BFF5CB6 F406B7ED EE386BFB 5A899FA5 AE9F2411 7C4B1FE6
            49286651 ECE45B3D C2007CB8 A163BF05 98DA4836 1C55D39A 69163FA8
            FD24CF5F 83655D23 DCA3AD96 1C62F356 208552BB 9ED52907 7096966D
            670C354E 4ABC9804 F1746C08 CA18217C 32905E46 2E36CE3B E39E772C
            180E8603 9B2783A2 EC07A28F B5C55DF0 6F4C52C9 DE2BCBF6 95581718
            3995497C EA956AE5 15D22618 98FA0510 15728E5A 8AAAC42D AD33170D
            04507A33 A85521AB DF1CBA64 ECFB8504 58DBEF0A 8AEA7157 5D060C7D
            B3970F85 A6E1E4C7 ABF5AE8C DB0933D7 1E8C94E0 4A25619D CEE3D226
            1AD2EE6B F12FFA06 D98A0864 D8760273 3EC86A64 521F2B18 177B200C
            BBE11757 7A615D6C 770988C0 BAD946E2 08E24FA0 74E5AB31 43DB5BFC
            E0FD108E 4B82D120 A9210801 1A723C12 A787E6D7 88719A10 BDBA5B26
            99C32718 6AF4E23C 1A946834 B6150BDA 2583E9CA 2AD44CE8 DBBBC2DB
            04DE8EF9 2E8EFC14 1FBECAA6 287C5947 4E6BC05D 99B2964F A090C3A2
            233BA186 515BE7ED 1F612970 CEE2D7AF B81BDD76 2170481C D0069127
            D5B05AA9 93B4EA98 8D8FDDC1 86FFB7DC 90A6C08F 4DF435C9 34063199
            FFFFFFFF FFFFFFFF
`.replace(/\s/g, ''));

// The transport supplies ordered read(count)/write(bytes). Crypto primitives
// come from the OS; RSA1 framing, SRP proofs and account policy remain JavaScript.
export class AccountAuthentication {
    static async create(crypto, username, password) {
        const server = new AccountAuthentication(crypto, username, password);
        server.rsa = await crypto.createRsaIdentity();
        return server;
    }
    constructor(crypto, username, password) {
        this.crypto = crypto; this.username = username; this.password = password;
    }
    async authenticate(transport) {
        const crypto = this.crypto, hash = (algorithm, ...parts) => crypto.hash(algorithm, ...parts);
        const readFrame = async () => {
            const size = new Fields(await transport.read(4)).number(4);
            if (!size || size > 16384) throw Error('Invalid authentication frame');
            return new Fields(await transport.read(size));
        };
        const writeFrame = bytes => transport.write(field(bytes, 4));
        const proofFrame = body => writeFrame(join(number(0, 2), number(2, 2), number(body.length + 4, 2), number(body.length, 4), body));
        const banner = text('RFB 003.889\n');
        await transport.write(banner);
        if (!equal(await transport.read(12), banner)) throw Error('Unsupported client protocol');
        await transport.write(Uint8Array.of(1, 33));
        if ((await transport.read(1))[0] !== 33) throw Error('Account authentication required');
        const greeting = await readFrame();
        if (greeting.number(2) !== 0x100 || !equal(greeting.take(4), text('RSA1')) || greeting.number(4) !== 0)
            throw Error('Invalid RSA1 greeting');
        await writeFrame(join(number(0, 2), field(this.rsa.publicKey, 4)));
        const identity = await readFrame();
        if (identity.number(2) !== 0x100 || !equal(identity.take(4), text('RSA1')) ||
            identity.number(2) !== 2 || identity.number(2) !== 256) throw Error('Invalid identity envelope');
        const decoded = await this.rsa.decrypt(identity.take(256));
        try {
            const account = new Fields(decoded), size = account.number(4);
            if (size < 7 || size > account.remaining) throw Error('Invalid sharing account');
            const name = account.field(4, 120);
            if (!name.length || !equal(name, text(this.username))) throw Error('Sharing account not recognized');
        } finally { decoded.fill(0); }

        const prime = padded(PRIME, 512), generator = padded(5n, 512);
        const salt = await crypto.random(16);
        const password = text(this.password);
        let expanded;
        try { expanded = await crypto.pbkdf2(password, salt, 10000, 128, 'SHA-512'); }
        finally { password.fill(0); }
        let x;
        try { x = integer(await hash('SHA-512', salt, await hash('SHA-512', Uint8Array.of(58), expanded))); }
        finally { expanded.fill(0); }
        const verifier = power(5n, x, PRIME), secretBytes = await crypto.random(64);
        const secret = integer(secretBytes) + 1n; secretBytes.fill(0);
        const k = integer(await hash('SHA-512', prime, generator));
        const publicB = padded((k * verifier + power(5n, secret, PRIME)) % PRIME, 512);
        const options = text('mda=SHA-512,kdf=SALTED-SHA512-PBKDF2');
        await proofFrame(join(Uint8Array.of(0), field(prime, 2), field(Uint8Array.of(5), 2),
            field(salt, 1), field(publicB, 2), number(10000, 8), field(options, 2)));
        const response = await readFrame();
        if (response.number(2) !== 0x100 || !equal(response.take(4), text('RSA1')) || response.number(2) !== 2)
            throw Error('Invalid SRP proof envelope');
        response.number(2);
        if (response.number(2) !== 0) throw Error('Invalid SRP proof prefix');
        const innerSize = response.number(2);
        if (innerSize < 580 || innerSize > response.remaining) throw Error('Invalid SRP proof size');
        const publicA = response.field(2, 512), clientProof = response.field(1, 64);
        if (publicA.length !== 512) throw Error('Invalid SRP public value');
        const a = integer(publicA);
        if (a <= 0n || a >= PRIME) throw Error('Invalid SRP public value');
        const u = integer(await hash('SHA-512', publicA, publicB));
        if (!u) throw Error('Invalid SRP scrambling value');
        const shared = padded(power(a * power(verifier, u, PRIME) % PRIME, secret, PRIME), 512);
        const sessionKey = await hash('SHA-512', shared); shared.fill(0);
        try {
            const xor = await hash('SHA-512', prime), generatorHash = await hash('SHA-512', generator);
            for (let index = 0; index < xor.length; index++) xor[index] ^= generatorHash[index];
            const expected = await hash('SHA-512', xor, await hash('SHA-512', new Uint8Array(0)), salt, publicA, publicB, sessionKey);
            const accepted = equal(expected, clientProof); expected.fill(0);
            if (!accepted) throw Error('Sharing password was not accepted');
            const proof = await hash('SHA-512', publicA, clientProof, sessionKey);
            await proofFrame(join(field(proof, 1), field(new Uint8Array(0), 1), field(new Uint8Array(0), 2), number(0, 4)));
            await transport.write(number(0, 4));
            return (await hash('SHA-256', sessionKey)).slice(0, 16);
        } finally { sessionKey.fill(0); }
    }
}
