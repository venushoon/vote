/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        desk: "#DCE8F0",   // 투표용지 바탕 하늘색
        ink: "#17233F",    // 인쇄 남색
        muted: "#4A5872",
        rule: "#B9C8D6",
        pen: "#1E46A8",    // 누르는 것
        stamp: "#D3222F",  // 도장과 득표에만 쓴다
      },
      fontFamily: {
        sans: ['"IBM Plex Sans KR"', '"Apple SD Gothic Neo"', '"Malgun Gothic"', "sans-serif"],
        title: ["Hahmlet", '"Nanum Myeongjo"', "AppleMyungjo", "Batang", "serif"],
      },
    },
  },
  plugins: [],
}
