"""Course uploads of several megabytes arrive."""
import io

from tests.support.elearning_studio import ADMIN, LIBRARY, make_course


def test_a_media_upload_of_several_megabytes_still_arrives(course_host):
    course = make_course(course_host.client)
    narration = b'ID3' + b'\x00' * (5 * 1024 * 1024)
    uploaded = course_host.client.post(f"{LIBRARY}/{course['id']}/assets", headers=ADMIN, content_type='multipart/form-data',
                                   data={'file': (io.BytesIO(narration), 'uitleg.mp3', 'audio/mpeg')})
    assert uploaded.status_code == 201, uploaded.json
    meta = course_host.store.get('elearning_assets/' + uploaded.json['asset']['id'])
    assert meta['size'] == len(narration) and course_host.storage.data[meta['path']] == narration
