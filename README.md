# 바둑또박

까망이와 하양이가 알려주는, 아이와 함께 배우는 바둑 게임이에요.

- 레슨: 돌 놓기, 숨구멍, 따내기
- 둘이 두기: 가족, 급수 로봇(30급~9단), 친구와 온라인
- 9·13·19줄 판, 접바둑, 한 수 시간, 무르기, 알려주기 켜기·끄기, 힌트, 집 세기, 전적

▶ https://mind031.github.io/badukttobak/

## 로봇 두뇌
- [KataGo](https://github.com/lightvector/KataGo)의 사람 바둑 신경망(b18c384nbt-humanv0)으로 고른 급수의 사람처럼 둬요. 힌트와 죽은 돌 찾기는 작은 신경망(g170-b6c96)이 맡아요. 둘 다 MIT 라이선스예요.
- 신경망 계산 코드는 [web-katrain](https://github.com/Sir-Teo/web-katrain)(MIT)에서, 계산 엔진은 TensorFlow.js(Apache 2.0)를 썼어요.
- 무게는 8비트로 줄였어요(약 27MB). 원본과 고르는 수가 98% 이상 같아요.
- 모든 계산은 기기 안에서 해요. 처음 한 번 받으면 기기에 저장돼요.

자세한 출처는 `ai/LICENSES.txt`에 있어요.
