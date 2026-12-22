"""Project image references shared by private logs and public showcases."""
import re

from fastapi import HTTPException

IMAGE_REF = re.compile(r'\[\[image:([A-Za-z0-9_-]{1,64})\]\]')


def log_images(db, project_id, text, public=False):
    images = []
    for file_id in dict.fromkeys(IMAGE_REF.findall(text)):
        row = db.execute('SELECT id, name, mime, is_public FROM project_files WHERE project_id = ? AND id = ?',
                         (project_id, file_id)).fetchone()
        if row and row['mime'].startswith('image/') and (not public or row['is_public']):
            images.append({'id': row['id'], 'name': row['name'], 'is_public': bool(row['is_public']),
                           'url': f'api/public-files/{file_id}' if public else f'api/projects/{project_id}/files/{file_id}'})
    return images


def validate_log_images(db, project_id, text, previous=''):
    old = set(IMAGE_REF.findall(previous))
    found = {image['id'] for image in log_images(db, project_id, text)}
    if set(IMAGE_REF.findall(text)) - old - found:
        raise HTTPException(422, '日誌只能插入這個專案素材庫中的圖片。')
