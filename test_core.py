from core import run
def test_demo():
    result=run({"text":"hello world"})
    assert result['words']==2
