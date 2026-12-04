export class AccountDto {
    
    id: number | null;
    web:string | null;
    acc: string | null;
    pin: string | null;
    IVacc?: string | null;
    IVpin?: string | null;
    /** SHA-256 of the effective AES key bytes; historical records may have no hash. */
    keyhash?: string | null;
    description: string | null; // 假设前端使用字符串表示日期
    classify: string | null;
    /** A local encrypted record that cannot be read using the selected AES key. */
    decryptionFailed?: boolean;
    
    constructor(
        id: number | null = null,
        web: string | null = null,
        acc: string | null = null,
        pin: string | null = null,
        description: string | null = null,
        classify: string | null = null,
        IVacc: string | null = null,
        IVpin: string | null = null,
        keyhash: string | null = null,
    ) {
        this.id = id;
        this.web = web;
        this.acc = acc;
        this.pin = pin;
        this.description = description;
        this.classify = classify;
        this.IVacc = IVacc;
        this.IVpin = IVpin;
        this.keyhash = keyhash;
    }
}
