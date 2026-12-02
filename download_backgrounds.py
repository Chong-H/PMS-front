#!/usr/bin/env python3
import requests
import os
from pathlib import Path

ALIST_URL = "http://192.168.10.1:5244"
USERNAME = "admin"
PASSWORD = "1234"
FOLDER_PATH = "/NVMe硬盘/UI模板/wise提取"
OUTPUT_DIR = Path("public/backgrounds")

def login():
    r = requests.post(f"{ALIST_URL}/api/auth/login", json={"username": USERNAME, "password": PASSWORD})
    r.raise_for_status()
    data = r.json()
    if data["code"] != 200:
        raise Exception(f"登录失败: {data['message']}")
    return data["data"]["token"]

def list_files(token, path):
    headers = {"Authorization": token}
    payload = {"path": path, "password": "", "page": 1, "per_page": 50, "refresh": False}
    r = requests.post(f"{ALIST_URL}/api/fs/list", headers=headers, json=payload)
    r.raise_for_status()
    data = r.json()
    if data["code"] != 200:
        raise Exception(f"列表失败: {data['message']}")
    return [item["name"] for item in data["data"]["content"] if not item["is_dir"]]

def download_file(token, path, filename, output_path):
    headers = {"Authorization": token}
    file_path = f"{path}/{filename}"
    payload = {"path": file_path, "password": ""}
    r = requests.post(f"{ALIST_URL}/api/fs/get", headers=headers, json=payload)
    r.raise_for_status()
    data = r.json()
    if data["code"] != 200:
        raise Exception(f"获取文件信息失败: {data['message']}")
    
    raw_url = data["data"]["raw_url"]
    img = requests.get(raw_url, headers=headers)
    img.raise_for_status()
    
    with open(output_path, "wb") as f:
        f.write(img.content)
    return len(img.content)

def main():
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    
    token = login()
    print(f"✓ 登录成功")
    
    files = list_files(token, FOLDER_PATH)
    print(f"✓ 找到 {len(files)} 个文件")
    
    png_files = [f for f in files if f.lower().endswith((".png", ".jpg", ".jpeg", ".webp"))]
    for name in sorted(png_files):
        output_path = OUTPUT_DIR / f"wise-{name}"
        try:
            size = download_file(token, FOLDER_PATH, name, output_path)
            print(f"  下载 {name} → {output_path.name} ({size // 1024} KB)")
        except Exception as e:
            print(f"  ✗ {name}: {e}")

if __name__ == "__main__":
    main()
