"""Update an existing verified Linux Electron DEB for the same runtime version.

The base packages must have the same Electron version as the new package.
All ELF binaries, launcher files, permissions, symlinks and maintainer scripts
are kept. Replace only the platform-independent application ASAR + unpacked
application assets, then regenerate package control metadata and checksums.
"""
import argparse, hashlib, io, pathlib, re, tarfile, tempfile, time

def read_ar(path):
    members = {}
    with path.open("rb") as f:
        assert f.read(8) == b"!<arch>\n", path
        while header := f.read(60):
            assert len(header) == 60 and header[-2:] == b"`\n"
            name = header[:16].decode("ascii").strip().rstrip("/")
            size = int(header[48:58])
            members[name] = f.read(size)
            assert len(members[name]) == size
            if size % 2:
                f.read(1)
    assert set(members) == {"debian-binary", "control.tar.gz", "data.tar.gz"}
    return members

def write_ar(path, parts):
    with path.open("wb") as f:
        f.write(b"!<arch>\n")
        for name, data in parts:
            f.write(f"{name+'/':16}{0:<12}{0:<6}{0:<6}{'100644':8}{len(data):<10}`\n".encode("ascii"))
            f.write(data)
            if len(data) % 2:
                f.write(b"\n")

def pack(base, resources, output, version, arch):
    parts=read_ar(base)
    old_prefix="./opt/WinUI on Web Gallery/resources/"
    app=old_prefix+"app.asar"
    unpack=old_prefix+"app.asar.unpacked"
    newfiles={app:resources/"app.asar"}
    for f in (resources/"app.asar.unpacked").rglob("*"):
        if f.is_file():
            rel=f.relative_to(resources/"app.asar.unpacked").as_posix()
            assert not rel.lower().endswith((".dll",".exe")), rel
            newfiles[unpack+"/"+rel]=f
    assert len(newfiles)>1
    md5, unchanged, added, size_total = {}, {}, set(), 0
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        dat=pathlib.Path(tmp)/"data.tar.gz"
        with tarfile.open(fileobj=io.BytesIO(parts["data.tar.gz"]),mode="r:gz") as src,tarfile.open(dat,"w:gz",compresslevel=6,format=tarfile.PAX_FORMAT) as dst:
            for m in src:
                if m.name==app or m.name==unpack or m.name.startswith(unpack+"/"):
                    continue
                if m.isfile():
                    raw=src.extractfile(m).read()
                    md5[m.name.removeprefix("./")]=hashlib.md5(raw).hexdigest()
                    unchanged[m.name]=hashlib.sha256(raw).hexdigest()
                    size_total+=m.size
                    dst.addfile(m,io.BytesIO(raw))
                else:
                    dst.addfile(m)
            dirs={unpack}
            for name,p in newfiles.items():
                if name.startswith(unpack+"/"):
                    cur=pathlib.PurePosixPath(name).parent
                    while str(cur).startswith("opt/"):
                        d="./"+str(cur)
                        if d==unpack or d.startswith(unpack+"/"):dirs.add(d)
                        cur=cur.parent
            for name in sorted(dirs,key=lambda x:(x.count("/"),x)):
                m=tarfile.TarInfo(name);m.type=tarfile.DIRTYPE;m.mode=0o755;m.mtime=0;dst.addfile(m)
            for name,p in sorted(newfiles.items()):
                raw=p.read_bytes();m=tarfile.TarInfo(name);m.mode=0o644;m.size=len(raw);m.mtime=0
                dst.addfile(m,io.BytesIO(raw))
                md5[name.removeprefix("./")]=hashlib.md5(raw).hexdigest()
                added.add(name);size_total+=m.size
        control=io.BytesIO()
        with tarfile.open(fileobj=io.BytesIO(parts["control.tar.gz"]),mode="r:gz") as src,tarfile.open(fileobj=control,mode="w:gz",compresslevel=6) as dst:
            for m in src:
                if not m.isfile():
                    dst.addfile(m);continue
                raw=src.extractfile(m).read()
                if m.name.removeprefix("./")=="control":
                    text=raw.decode("utf-8")
                    assert f"Architecture: {arch}" in text
                    text=re.sub(r"(?m)^Version: .*$","Version: "+version,text)
                    text=re.sub(r"(?m)^Installed-Size: .*$",f"Installed-Size: {(size_total+1023)//1024}",text)
                    raw=text.encode("utf-8")
                elif m.name.removeprefix("./")=="md5sums":
                    raw="".join(f"{digest}  {name}\n" for name,digest in sorted(md5.items())).encode("utf-8")
                m.size=len(raw);dst.addfile(m,io.BytesIO(raw))
        write_ar(output,[("debian-binary",parts["debian-binary"]),("control.tar.gz",control.getvalue()),("data.tar.gz",dat.read_bytes())])
    # Read the output archive afresh, verify all content, ELF arch, and checksums.
    result=read_ar(output)
    with tarfile.open(fileobj=io.BytesIO(result["data.tar.gz"]),mode="r:gz") as t:
        seen=set()
        for m in t:
            if not m.isfile():continue
            raw=t.extractfile(m).read();seen.add(m.name)
            assert hashlib.md5(raw).hexdigest()==md5[m.name.removeprefix("./")],m.name
            if m.name in newfiles:assert raw==newfiles[m.name].read_bytes(),m.name
            else:assert hashlib.sha256(raw).hexdigest()==unchanged[m.name],m.name
            if m.name=="./opt/WinUI on Web Gallery/winuionweb-desktop":
                assert raw[:4]==b"\x7fELF" and int.from_bytes(raw[18:20],"little")==({"amd64":62,"arm64":183}[arch]),arch
        assert seen==set(unchanged)|added
    print(f"{arch}: verified {len(unchanged)} unchanged runtime files, {len(added)} updated application files, {output.stat().st_size} bytes")

if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("base",type=pathlib.Path);p.add_argument("resources",type=pathlib.Path);p.add_argument("output",type=pathlib.Path);p.add_argument("--version",required=True);p.add_argument("--arch",choices=["amd64","arm64"],required=True)
    a=p.parse_args();pack(a.base,a.resources,a.output,a.version,a.arch)
